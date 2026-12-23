import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';

import {
  deleteStoreQuestion,
  type CreateDocumentStoreData,
  type DocumentStore,
  type UpdateDocumentStoreData,
} from '@/lib/library/document-stores';
import type { ScriptoriumTabPayload } from '@/lib/workspace/types';

import { SUBSYSTEM_BACKDROP_REPORTER, injectSubsystemBackgroundStyle } from '../../theme/subsystem-info';
import { DialogService } from '../../ui/dialog.service';
import { EmptyStatePanel } from '../../ui/empty-state';
import { PageTitle } from '../../ui/page-title';
import { reportWorkspaceBackdrop } from '../../workspace/workspace-backdrop';
import { WorkspaceTabRef, inTabDrilldown, onTabActivated } from '../../workspace/workspace-tab';
import { ConvertStoreDialog } from './convert-store-dialog';
import { CreateStoreDialog } from './create-store-dialog';
import { DeconvertStoreDialog } from './deconvert-store-dialog';
import { injectScriptoriumStores } from './document-stores-data';
import { EditStoreDialog } from './edit-store-dialog';
import { StoreCard } from './store-card';
import { StoreDetail } from './store-detail';

/**
 * The Scriptorium tab: every document store as a card, and what is done to
 * them. The port of `ScriptoriumView` (`app/scriptorium/ScriptoriumView.tsx`)
 * and of the grid it draws (`components/DocumentStoresGrid.tsx`).
 *
 * A store opens in place, over the list, and the tab's payload may ask for one
 * (`/scriptorium/<id>`).
 */
@Component({
  selector: 'qt-scriptorium-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConvertStoreDialog, CreateStoreDialog, DeconvertStoreDialog, EditStoreDialog, EmptyStatePanel, PageTitle, StoreCard, StoreDetail],
  providers: [
    // The Scriptorium's picture joins the workspace's one arbitrated backdrop.
    { provide: SUBSYSTEM_BACKDROP_REPORTER, useValue: (url: () => string | null) => reportWorkspaceBackdrop(url, () => false) },
  ],
  host: { class: 'contents' },
  template: `
    @if (data.loading()) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="qt-section-title">Loading document stores...</p>
      </div>
    } @else if (data.error()) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="text-lg qt-text-destructive">Error: {{ data.error() }}</p>
      </div>
    } @else if (drilldown.selectedId()) {
      <!-- Tracked by its id, so another store makes a new page and carries nothing across. -->
      @for (storeId of [drilldown.selectedId()]; track storeId) {
        @defer (on immediate) {
          <qt-store-detail
            [storeId]="storeId ?? ''"
            (closed)="drilldown.selectedId.set(null)"
            (storeOpened)="drilldown.selectedId.set($event)"
          />
        } @placeholder {
          <p class="qt-section-title p-6">Loading document store…</p>
        }
      }
    } @else {
      <div class="qt-page-container qt-text" [style]="background()">
        <div class="flex flex-wrap items-center justify-between gap-4 border-b qt-border-default/60 pb-6">
          <div>
            <qt-page-title kind="scriptorium" headingClass="qt-page-title" />
            <p class="mt-1 qt-text-small">Your document stores, every one of them searchable: some read a folder on your own machine, the rest are kept inside Quilltap itself</p>
          </div>
          <button type="button" class="qt-button-primary" (click)="creating.set(true)">Add Document Store</button>
        </div>

        @if (data.stores().length === 0) {
          <qt-empty-state-panel>
            <p class="mb-4 text-lg qt-text-secondary">No document stores yet</p>
            <p class="mb-6 qt-text-small max-w-md mx-auto">
              A document store is a searchable collection of files. Point one at a folder on your machine, an
              Obsidian vault included, or keep its files inside Quilltap itself; either way your characters may read it.
            </p>
            <button type="button" class="qt-button-primary" (click)="creating.set(true)">Add your first document store</button>
          </qt-empty-state-panel>
        } @else {
          <div class="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            @for (store of data.stores(); track store.id) {
              <qt-store-card
                [store]="store"
                [scanning]="scanning().has(store.id)"
                (opened)="drilldown.selectedId.set(store.id)"
                (scanAsked)="scan(store.id)"
                (convertAsked)="converting.set(store)"
                (deconvertAsked)="deconverting.set(store)"
                (editAsked)="editing.set(store)"
                (deleteAsked)="remove(store.id)"
              />
            }
          </div>
        }

        <qt-create-store-dialog [open]="creating()" (submitted)="create($event)" (closed)="creating.set(false)" />
        @if (editing(); as store) {
          <qt-edit-store-dialog [store]="store" (submitted)="update(store.id, $event)" (closed)="editing.set(null)" />
        }
        @if (converting(); as store) {
          <qt-convert-store-dialog [store]="store" (confirmed)="convert(store.id)" (closed)="converting.set(null)" />
        }
        <qt-deconvert-store-dialog [store]="deconverting()" (confirmed)="deconvert($event)" (closed)="deconverting.set(null)" />
      </div>
    }
  `,
})
export class ScriptoriumView {
  private readonly dialogs = inject(DialogService);
  private readonly tab = inject(WorkspaceTabRef, { optional: true });
  protected readonly data = injectScriptoriumStores();
  protected readonly drilldown = inTabDrilldown(() => (this.tab?.tab().payload as ScriptoriumTabPayload | undefined)?.storeId);
  protected readonly background = injectSubsystemBackgroundStyle('scriptorium');

  protected readonly creating = signal(false);
  protected readonly editing = signal<DocumentStore | null>(null);
  protected readonly converting = signal<DocumentStore | null>(null);
  protected readonly deconverting = signal<DocumentStore | null>(null);
  /** The stores whose scan was asked for here and has not been answered. */
  protected readonly scanning = signal<ReadonlySet<string>>(new Set());

  constructor() {
    // Coming back to the tab reads the list again; what is on screen stays while it does.
    onTabActivated(() => void this.data.refresh());
  }

  protected async create(data: CreateDocumentStoreData): Promise<void> {
    if (await this.data.createStore(data)) this.creating.set(false);
  }

  protected async update(id: string, data: UpdateDocumentStoreData): Promise<void> {
    if (await this.data.updateStore(id, data)) this.editing.set(null);
  }

  protected async remove(id: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: deleteStoreQuestion(id, this.data.stores()),
      confirmLabel: 'Delete document store',
      tone: 'danger',
    });
    if (confirmed) await this.data.deleteStore(id);
  }

  protected async scan(id: string): Promise<void> {
    this.scanning.update((ids) => new Set(ids).add(id));
    await this.data.scanStore(id);
    this.scanning.update((ids) => new Set([...ids].filter((other) => other !== id)));
  }

  protected async convert(id: string): Promise<void> {
    this.converting.set(null);
    await this.data.convertStore(id);
  }

  protected async deconvert(targetPath: string): Promise<void> {
    const store = this.deconverting();
    if (!store) return;
    this.deconverting.set(null);
    await this.data.deconvertStore(store.id, targetPath);
  }
}
