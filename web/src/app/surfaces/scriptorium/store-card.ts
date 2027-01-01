import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { ARCHIVED_OWNER_HINT, frozenHint, frozenNotice, type DocumentStore } from '@/lib/library/document-stores';
import { storeIsFrozen } from '@/lib/mount-index/capabilities';
import { formatBytes } from '@/lib/utils/format-bytes';

import { ActivateOnKey } from '../../ui/activate-on-key';
import { Icon } from '../../ui/icon';

const MOUNT_BADGES: Record<DocumentStore['mountType'], { look: string; label: string }> = {
  filesystem: { look: 'qt-badge-info', label: 'Filesystem' },
  obsidian: { look: 'qt-badge-related', label: 'Obsidian' },
  database: { look: 'qt-badge-success', label: 'Database' },
};

/**
 * One document store: what it is and where, how its scan and its embedding
 * stand, what it holds, and what may be done to it.
 */
@Component({
  selector: 'qt-store-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActivateOnKey, Icon],
  host: { class: 'contents' },
  template: `
    <!-- A pointer's shortcut to what the store's name does from the keyboard. -->
    <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
    <div
      class="qt-entity-card cursor-pointer hover:qt-border-primary/50 transition-colors"
      (click)="onCardClick($event)"
    >
      <div class="flex items-start justify-between mb-3">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-lg flex items-center justify-center qt-bg-muted shrink-0">
            <qt-icon name="database" class="w-5 h-5 qt-text-secondary" />
          </div>
          <div class="min-w-0">
            <h2 class="qt-section-title truncate"><span role="button" tabindex="0" qtActivateOnKey>{{ store().name }}</span></h2>
            <p class="qt-text-small truncate" [title]="store().basePath || 'Database-backed — no path'">
              @if (store().basePath) {
                {{ store().basePath }}
              } @else {
                <em class="qt-text-secondary">Database-backed — no path</em>
              }
            </p>
          </div>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 mb-3">
        @if (store().storeType === 'character') {
          <span class="qt-badge-related inline-flex items-center" title="Character store">Character</span>
        } @else {
          <span class="qt-badge-info inline-flex items-center" title="Documents store">Documents</span>
        }
        <span class="inline-flex items-center" [class]="mount().look">{{ mount().label }}</span>
        @switch (store().scanStatus) {
          @case ('scanning') {
            <span class="qt-badge-warning inline-flex items-center gap-1">
              <span class="h-1.5 w-1.5 animate-pulse rounded-full qt-dot-warning"></span>
              Scanning
            </span>
          }
          @case ('error') {
            <span class="qt-badge-destructive inline-flex items-center gap-1" [title]="store().lastScanError || 'Scan error'">Error</span>
          }
        }
        @switch (store().conversionStatus) {
          @case ('converting') {
            <span class="qt-badge-warning inline-flex items-center gap-1">
              <span class="h-1.5 w-1.5 animate-pulse rounded-full qt-dot-warning"></span>
              Converting
            </span>
          }
          @case ('deconverting') {
            <span class="qt-badge-warning inline-flex items-center gap-1">
              <span class="h-1.5 w-1.5 animate-pulse rounded-full qt-dot-warning"></span>
              Deconverting
            </span>
          }
          @case ('error') {
            <span class="qt-badge-destructive inline-flex items-center gap-1" [title]="store().conversionError || 'Conversion error'">Conversion error</span>
          }
        }
        @if (store().chunkCount !== 0) {
          @if (store().embeddedChunkCount === store().chunkCount) {
            <span class="qt-badge-success inline-flex items-center gap-1">
              <span class="h-1.5 w-1.5 rounded-full qt-dot-success"></span>
              Embedded
            </span>
          } @else {
            <span class="qt-badge-warning inline-flex items-center gap-1">
              <span class="h-1.5 w-1.5 animate-pulse rounded-full qt-dot-warning"></span>
              {{ embeddedPercent() }}% embedded
            </span>
          }
        }
        @if (frozen()) {
          <span class="qt-badge-disabled inline-flex items-center" [attr.title]="hint()">Frozen</span>
        }
        @if (store().ownerArchived) {
          <span class="qt-badge-disabled inline-flex items-center" [attr.title]="archivedHint">Archived</span>
        }
      </div>

      <div class="grid grid-cols-3 gap-2 mb-3 text-center">
        <div class="rounded-lg qt-bg-muted/50 px-2 py-1.5">
          <div class="qt-section-title">{{ store().fileCount }}</div>
          <div class="text-xs qt-text-secondary">Files</div>
        </div>
        <div class="rounded-lg qt-bg-muted/50 px-2 py-1.5">
          <div class="qt-section-title">{{ size() }}</div>
          <div class="text-xs qt-text-secondary">Total Size</div>
        </div>
        <div class="rounded-lg qt-bg-muted/50 px-2 py-1.5">
          <div class="text-xs qt-text-secondary mt-1">Scanned</div>
          <div class="qt-text-label-xs qt-text">{{ lastScanned() }}</div>
        </div>
      </div>

      @if (notice(); as said) {
        <p class="qt-alert-warning mb-3 qt-text-small">{{ said }}</p>
      }
      @if (store().strandedInFolder) {
        <p class="qt-alert-warning mb-3 qt-text-small">
          This store has strayed. Quilltap looks for it in its own ledgers, so while it lodges in a folder much of
          what it holds goes unread, and new arrivals may be turned away. Press Convert to bring it home.
        </p>
      }

      <div class="qt-entity-card-actions flex gap-2 flex-wrap">
        <button
          type="button"
          class="qt-button-secondary flex-1 inline-flex items-center justify-center gap-1.5"
          [class]="busy() ? 'opacity-50 cursor-not-allowed' : ''"
          title="Scan for changes"
          [disabled]="busy()"
          (click)="scanAsked.emit()"
        >
          <qt-icon name="refresh" [class]="scanningNow() ? 'w-4 h-4 animate-spin' : 'w-4 h-4'" />
          {{ scanningNow() ? 'Scanning...' : 'Scan' }}
        </button>
        @if (store().mountType === 'database') {
          @if (store().mayDeconvert) {
            <button
              type="button"
              class="qt-button-secondary inline-flex items-center justify-center gap-1.5"
              [class]="busy() ? 'opacity-50 cursor-not-allowed' : ''"
              title="Export everything out to a filesystem directory and switch to filesystem-backed"
              [disabled]="busy()"
              (click)="deconvertAsked.emit()"
            >
              <qt-icon name="download" [class]="store().conversionStatus === 'deconverting' ? 'w-4 h-4 animate-pulse' : 'w-4 h-4'" />
              {{ store().conversionStatus === 'deconverting' ? 'Deconverting...' : 'Deconvert' }}
            </button>
          }
        } @else {
          <button
            type="button"
            class="qt-button-secondary inline-flex items-center justify-center gap-1.5"
            [class]="busy() ? 'opacity-50 cursor-not-allowed' : ''"
            title="Move every file into the encrypted database and switch to database-backed"
            [disabled]="busy()"
            (click)="convertAsked.emit()"
          >
            <qt-icon name="upload" [class]="store().conversionStatus === 'converting' ? 'w-4 h-4 animate-pulse' : 'w-4 h-4'" />
            {{ store().conversionStatus === 'converting' ? 'Converting...' : 'Convert' }}
          </button>
        }
        <button
          type="button"
          class="qt-button-secondary"
          [class]="converting() ? 'opacity-50 cursor-not-allowed' : ''"
          title="Edit document store"
          aria-label="Edit document store"
          [disabled]="converting()"
          (click)="editAsked.emit()"
        >
          <qt-icon name="pencil" class="w-4 h-4" />
        </button>
        <button
          type="button"
          class="qt-button-secondary qt-shadow-sm hover:qt-text-destructive"
          [class]="busy() ? 'opacity-50 cursor-not-allowed' : ''"
          [attr.title]="deleteHint()"
          aria-label="Delete document store"
          [disabled]="busy()"
          (click)="deleteAsked.emit()"
        >
          <qt-icon name="trash" class="w-4 h-4" />
        </button>
      </div>
    </div>
  `,
})
export class StoreCard {
  readonly store = input.required<DocumentStore>();
  /** A scan asked for here has not been answered yet. */
  readonly scanning = input(false);

  readonly opened = output<void>();
  readonly scanAsked = output<void>();
  readonly convertAsked = output<void>();
  readonly deconvertAsked = output<void>();
  readonly editAsked = output<void>();
  readonly deleteAsked = output<void>();

  protected readonly mount = computed(() => MOUNT_BADGES[this.store().mountType] ?? MOUNT_BADGES.filesystem);
  protected readonly size = computed(() => formatBytes(this.store().totalSizeBytes));
  protected readonly embeddedPercent = computed(() => Math.round((this.store().embeddedChunkCount / this.store().chunkCount) * 100));
  protected readonly lastScanned = computed(() => {
    const at = this.store().lastScannedAt;
    return at
      ? new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : 'Never';
  });

  protected readonly converting = computed(() => ['converting', 'deconverting'].includes(this.store().conversionStatus));
  protected readonly scanningNow = computed(() => this.scanning() || this.store().scanStatus === 'scanning');
  protected readonly frozen = computed(() => storeIsFrozen(this.store()));
  protected readonly hint = computed(() => frozenHint(this.store()));
  protected readonly archivedHint = ARCHIVED_OWNER_HINT;
  protected readonly notice = computed(() => frozenNotice(this.store()));
  protected readonly busy = computed(() => this.scanningNow() || this.converting());

  /** Why Delete waits, or what it does. The server refuses it during a scan and a conversion. */
  protected readonly deleteHint = computed(() =>
    this.scanningNow()
      ? 'The shelves are being gone through; wait for the scan to finish before you do away with the store'
      : this.converting()
        ? 'The store is being moved; wait for that to finish before you do away with it'
        : 'Delete document store',
  );

  protected onCardClick(event: MouseEvent): void {
    // The card's own buttons answer for themselves.
    if ((event.target as HTMLElement).closest('button, a')) return;
    this.opened.emit();
  }
}
