import { ChangeDetectionStrategy, Component, computed, input, model, signal } from '@angular/core';

import type { DocumentStore } from '@/lib/groups/group-page';
import { formatBytes } from '@/lib/utils/format-bytes';

import { CollapsibleCard, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';

/**
 * The document stores linked to a group, with link and unlink: the port of
 * `GroupLinkedStoresCard` (`app/aurora/groups/components/GroupLinkedStoresCard.tsx`).
 */
@Component({
  selector: 'qt-group-linked-stores-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardIcon, Icon],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card title="The Scriptorium" [description]="description()" [(open)]="expanded">
      <qt-icon qtCollapsibleCardIcon name="scriptorium" class="w-5 h-5 qt-text-primary" />

      @if (linkedStores().length === 0) {
        <div class="p-4 text-center qt-text-secondary">
          <p>No document stores linked.</p>
          <p class="qt-text-small mt-1">Link a document store to enable AI-powered file editing and search.</p>
        </div>
      } @else {
        <div class="max-h-64 overflow-y-auto p-2 space-y-1">
          @for (store of linkedStores(); track store.id) {
            <div
              class="flex items-center justify-between p-3 rounded-lg transition-colors"
              [class]="store.enabled ? 'hover:qt-bg-muted' : 'qt-bg-muted'"
            >
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2">
                  <p class="qt-label truncate">{{ store.name }}</p>
                  <span class="qt-text-xs qt-bg-muted px-2 py-0.5 rounded-full flex-shrink-0">{{ store.mountType }}</span>
                  @if (!store.enabled) {
                    <span class="qt-text-xs qt-text-secondary flex-shrink-0">(disabled)</span>
                  }
                </div>
                <p class="qt-text-xs qt-text-secondary mt-1">
                  {{ store.fileCount }} file{{ store.fileCount !== 1 ? 's' : '' }} &bull; {{ size(store) }}
                </p>
              </div>
              <button
                type="button"
                class="ml-2 flex-shrink-0 p-1.5 rounded hover:qt-text-destructive transition-colors disabled:opacity-50"
                title="Unlink document store"
                aria-label="Unlink document store"
                [disabled]="unlinking() === store.id"
                (click)="unlinkStore(store.id)"
              >
                <qt-icon name="close" class="w-4 h-4" />
              </button>
            </div>
          }
        </div>
      }

      <div class="p-2 border-t qt-border-default">
        @if (!picking()) {
          <button
            type="button"
            class="w-full qt-button qt-button-primary text-sm"
            [disabled]="unlinkedStores().length === 0"
            [attr.title]="unlinkedStores().length === 0 ? 'All document stores are already linked' : ''"
            (click)="picking.set(true)"
          >
            Link Document Store
          </button>
        } @else {
          <div class="space-y-2">
            <select
              #choice
              class="qt-select"
              aria-label="Document store to link"
              (change)="selectedId.set(choice.value || null)"
            >
              <option value="" [selected]="!selectedId()">Select a document store...</option>
              @for (store of unlinkedStores(); track store.id) {
                <option [value]="store.id" [selected]="selectedId() === store.id">{{ store.name }}</option>
              }
            </select>
            <div class="flex gap-2">
              <button
                type="button"
                class="flex-1 qt-button qt-button-primary text-sm"
                [disabled]="!selectedId() || linking()"
                (click)="linkSelected()"
              >
                {{ linking() ? 'Linking...' : 'Link' }}
              </button>
              <button type="button" class="flex-1 qt-button qt-button-secondary text-sm" (click)="stopPicking()">
                Cancel
              </button>
            </div>
          </div>
        }
      </div>
    </qt-collapsible-card>
  `,
})
export class GroupLinkedStoresCard {
  readonly linkedStores = input.required<DocumentStore[]>();
  readonly allStores = input.required<DocumentStore[]>();
  /** Each resolves whether it worked. */
  readonly link = input.required<(storeId: string) => Promise<boolean>>();
  readonly unlink = input.required<(storeId: string) => Promise<boolean>>();
  readonly expanded = model(false);

  protected readonly picking = signal(false);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly linking = signal(false);
  protected readonly unlinking = signal<string | null>(null);

  protected readonly description = computed(() => {
    const count = this.linkedStores().length;
    return `${count} store${count !== 1 ? 's' : ''} linked`;
  });
  protected readonly unlinkedStores = computed(() => {
    const linked = new Set(this.linkedStores().map((store) => store.id));
    return this.allStores().filter((store) => !linked.has(store.id));
  });

  protected size(store: DocumentStore): string {
    return formatBytes(store.totalSizeBytes);
  }

  protected stopPicking(): void {
    this.picking.set(false);
    this.selectedId.set(null);
  }

  protected async linkSelected(): Promise<void> {
    const id = this.selectedId();
    if (!id) return;
    this.linking.set(true);
    try {
      if (await this.link()(id)) this.stopPicking();
    } finally {
      this.linking.set(false);
    }
  }

  protected async unlinkStore(id: string): Promise<void> {
    this.unlinking.set(id);
    try {
      await this.unlink()(id);
    } finally {
      this.unlinking.set(null);
    }
  }
}
