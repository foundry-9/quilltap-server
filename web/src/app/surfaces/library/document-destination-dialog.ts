import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { injectQuery, QueryClient } from '@tanstack/angular-query';

import type { DestinationMode } from '@/lib/folder-browser/destination';
import type { BrowserStore } from '@/lib/folder-browser/document-actions';
import { DESTINATION_NOTES, eligibleStores, summarizeStores, type DocumentDestination, type StoreSummary } from '@/lib/library/destination';
import { fetchDocumentListing } from '@/lib/library/source';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

import { injectDocumentStores } from '../../data/document-stores';
import { mintDialogId } from '../../ui/dialog-focus';
import { DestinationPickerDialog } from '../item-browser/destination-picker-dialog';

export type { DocumentDestination, StoreSummary } from '@/lib/library/destination';

/** The stores a destination may be chosen from, with their capabilities derived (`useStoreCatalogue`). */
export function injectStoreCatalogue() {
  return injectDocumentStores<DocMountPoint, StoreSummary[]>({ select: summarizeStores });
}

/**
 * Move, copy or hard link a store's files or a folder to a folder in this
 * store or another, or save something new there: the destination picker with a
 * store chooser above the folders. The port of `DocumentDestinationDialog`
 * (`components/library/DocumentDestinationDialog.tsx`). The stores offered are
 * those that can take what is sent. Mount it while something is being sent;
 * its content (a save's filename) is drawn under the folder list.
 */
@Component({
  selector: 'qt-document-destination-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DestinationPickerDialog],
  host: { class: 'contents' },
  template: `
    <qt-destination-picker-dialog
      [mode]="mode()"
      [subject]="subject()"
      [containerKey]="destinationId()"
      [folders]="folders()"
      [loading]="listing.isLoading()"
      rootLabel="Top of the store"
      [createFolder]="createFolder"
      [creating]="creating()"
      [currentFolder]="destinationId() === source()?.id ? currentFolder() : null"
      [working]="working()"
      [note]="note() ?? notes[mode()]"
      [submitBlocked]="submitBlocked()"
      [overlayClass]="overlayClass()"
      (closed)="closed.emit()"
      (submitted)="submit($event)"
      (highlightChanged)="destinationChanged.emit()"
    >
      <ng-container qtDestinationContainer>
        <div class="mb-3">
          <label [attr.for]="storeFieldId" class="qt-label block mb-1">Store</label>
          <select #choice [id]="storeFieldId" class="qt-select w-full" [disabled]="working() || stores.isLoading()" (change)="choose(choice.value)">
            @if (eligible().length === 0) {
              <option value="">{{ stores.isLoading() ? 'Loading stores…' : 'No store can take this' }}</option>
            }
            @for (store of eligible(); track store.id) {
              <option [value]="store.id" [selected]="store.id === destinationId()">{{ store.name }}{{ store.id === source()?.id ? ' (this store)' : '' }}</option>
            }
          </select>
        </div>
      </ng-container>
      <ng-content />
    </qt-destination-picker-dialog>
  `,
})
export class DocumentDestinationDialog {
  readonly mode = input.required<DestinationMode>();
  /** The store the items come from; absent for a save of something new. */
  readonly source = input<BrowserStore>();
  /** What is sent, for the title (`"notes.md"`, `3 files`, `folder "Drafts"`). */
  readonly subject = input.required<string>();
  /** The folder the items share in the source store (disabled for a move there), or null. */
  readonly currentFolder = input<string | null>(null);
  readonly working = input(false);
  /** Hold the submit until the caller's own fields are ready. */
  readonly submitBlocked = input(false);
  /** The explanatory line, in place of the mode's own. */
  readonly note = input<string>();
  /** A store to start on when nothing is chosen yet. */
  readonly initialStoreId = input<string>();
  /** Extra overlay classes (a raised layer when opened over a floating surface). */
  readonly overlayClass = input('');

  readonly closed = output<void>();
  readonly submitted = output<DocumentDestination>();
  /** Another store or folder was chosen: what the caller said of the last one no longer holds. */
  readonly destinationChanged = output<void>();

  private readonly queryClient = inject(QueryClient);
  protected readonly notes = DESTINATION_NOTES;
  protected readonly storeFieldId = mintDialogId();
  protected readonly stores = injectStoreCatalogue();
  protected readonly chosen = signal<string | null>(null);
  protected readonly creating = signal(false);

  protected readonly eligible = computed(() => eligibleStores(this.stores.data() ?? [], this.mode(), this.source()));
  protected readonly destinationId = computed(() => {
    const eligible = this.eligible();
    const wanted = [this.chosen(), this.source()?.id ?? this.initialStoreId()];
    return wanted.find((id) => id && eligible.some((store) => store.id === id)) ?? eligible[0]?.id ?? '';
  });

  protected readonly listing = injectQuery(() => {
    const id = this.destinationId();
    return {
      queryKey: queryKeys.mountPoints.files(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchDocumentListing(id, signal),
      enabled: id !== '',
    };
  });
  protected readonly folders = computed(() =>
    this.destinationId()
      ? [...(this.listing.data()?.folders ?? [])]
          .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
          .map((path) => ({ path }))
      : [],
  );

  protected readonly createFolder = async (path: string): Promise<{ path: string }> => {
    const id = this.destinationId();
    this.creating.set(true);
    try {
      await apiFetch(`/api/v1/mount-points/${encodeURIComponent(id)}/folders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      });
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.store(id) });
      return { path };
    } finally {
      this.creating.set(false);
    }
  };

  protected choose(storeId: string): void {
    this.chosen.set(storeId);
    this.destinationChanged.emit();
  }

  protected submit(folder: string): void {
    const mountPointId = this.destinationId();
    if (mountPointId) this.submitted.emit({ mountPointId, folder });
  }
}
