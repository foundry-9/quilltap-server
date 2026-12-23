import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core';
import { QueryClient, injectQuery, keepPreviousData } from '@tanstack/angular-query';

import type { MemoryCharacterListResponse, MemoryWithTagDetails } from '@/lib/api/contract/responses/memories';
import { getErrorMessage } from '@/lib/error-utils';
import { fetchJson } from '@/lib/fetch-helpers';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { DialogService } from '../../ui/dialog.service';
import { EmptyState } from '../../ui/empty-state';
import { ErrorAlert } from '../../ui/error-alert';
import { ListPager } from '../../ui/list-pager';
import { LoadingState } from '../../ui/loading-state';
import { Modal, ModalFooter } from '../../ui/modal';
import { SectionHeader } from '../../ui/section-header';
import { ToastService } from '../../ui/toast.service';
import { MaintenanceDialog } from './maintenance-dialog';
import { MemoryCard } from './memory-card';
import { MemoryEditor } from './memory-editor';

type SortBy = 'createdAt' | 'updatedAt' | 'importance';
type Source = 'ALL' | 'AUTO' | 'MANUAL' | 'CONSOLIDATED';
type Tier = 'ALL' | 'hot' | 'cold';

const MEMORIES_PER_PAGE = 30;
const NO_MEMORIES: MemoryWithTagDetails[] = [];

/** How long typing must pause before the term is looked for (#269). */
export const MEMORY_SEARCH_DEBOUNCE_MS = 300;

/**
 * A character's memories, a page at a time, to search, sort, write, correct
 * and tear out: the port of `MemoryList` (`components/memory/memory-list.tsx`).
 * The character page's History section shows it.
 *
 * @example
 * <qt-memory-list [characterId]="id" [refreshKey]="refreshKey()" />
 */
@Component({
  selector: 'qt-memory-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EmptyState,
    ErrorAlert,
    ListPager,
    LoadingState,
    MaintenanceDialog,
    MemoryCard,
    MemoryEditor,
    Modal,
    ModalFooter,
    SectionHeader,
  ],
  host: { class: 'block' },
  template: `
    @if (query.isPending()) {
      <qt-loading-state message="Loading memories..." />
    } @else {
      <div class="space-y-4">
        <div class="flex items-center justify-between gap-4">
          <qt-section-header title="Memories" [count]="total()" actionLabel="Add Memory" (acted)="edit(null)" />
          @if (memories().length > 0) {
            <button
              type="button"
              class="px-3 py-1.5 qt-bg-muted qt-text text-sm rounded-lg qt-hover-accent"
              title="Fold repetitions, consolidate, and keep this character under the cap"
              (click)="maintaining.set(true)"
            >
              Maintenance
            </button>
          }
        </div>

        <div class="flex flex-wrap gap-3 items-center">
          <div class="flex-1 min-w-[200px]">
            <input
              #term
              type="text"
              class="qt-input text-sm"
              placeholder="Search memories..."
              aria-label="Search memories"
              [value]="typed()"
              (input)="typed.set(term.value)"
            />
          </div>
          <select #sort class="qt-select w-auto" aria-label="Sort memories by" (change)="filter({ sortBy: sort.value })">
            <option value="createdAt" [selected]="filters().sortBy === 'createdAt'">Created Date</option>
            <option value="updatedAt" [selected]="filters().sortBy === 'updatedAt'">Updated Date</option>
            <option value="importance" [selected]="filters().sortBy === 'importance'">Importance</option>
          </select>
          <button
            type="button"
            class="px-3 py-2 text-sm border qt-border-input qt-bg-default qt-text rounded-lg qt-hover-accent"
            [attr.title]="filters().sortOrder === 'asc' ? 'Ascending' : 'Descending'"
            (click)="filter({ sortOrder: filters().sortOrder === 'asc' ? 'desc' : 'asc' })"
          >{{ filters().sortOrder === 'asc' ? '↑' : '↓' }}</button>
          <select #source class="qt-select w-auto" aria-label="Filter by source" (change)="filter({ sourceFilter: source.value })">
            <option value="ALL" [selected]="filters().sourceFilter === 'ALL'">All Sources</option>
            <option value="AUTO" [selected]="filters().sourceFilter === 'AUTO'">Auto-generated</option>
            <option value="MANUAL" [selected]="filters().sourceFilter === 'MANUAL'">Manual</option>
            <option value="CONSOLIDATED" [selected]="filters().sourceFilter === 'CONSOLIDATED'">Consolidated (digests)</option>
          </select>
          <select #tier class="qt-select w-auto" aria-label="Filter by tier" (change)="filter({ tierFilter: tier.value })">
            <option value="ALL" [selected]="filters().tierFilter === 'ALL'">All Memories</option>
            <option value="hot" [selected]="filters().tierFilter === 'hot'">Active</option>
            <option value="cold" [selected]="filters().tierFilter === 'cold'">Archived</option>
          </select>
          <label class="flex items-center gap-2 cursor-pointer qt-text-xs" title="Show only the standing facts you have set in stone">
            <input #keystones type="checkbox" class="qt-checkbox" [checked]="filters().keystoneOnly" (change)="filter({ keystoneOnly: keystones.checked })" />
            Keystones only
          </label>
        </div>

        @if (failure(); as reason) {
          <qt-error-alert [message]="reason" retryable (retried)="query.refetch()" />
        }
        @if (memories().length === 0) {
          <qt-empty-state
            variant="muted"
            [title]="search() ? 'No memories match your search' : 'No memories yet'"
            [description]="search() ? undefined : 'Memories will be created automatically during conversations, or you can add them manually.'"
          />
        } @else {
          <!-- The page before stays, dimmed, until the next one comes. -->
          <div
            class="grid gap-4 sm:grid-cols-1 lg:grid-cols-2 transition-opacity"
            [class.opacity-60]="turning()"
            [attr.aria-busy]="turning()"
          >
            @for (memory of memories(); track memory.id) {
              <qt-memory-card
                [memory]="memory"
                [editable]="true"
                [deleting]="deletingId() === memory.id"
                (editWanted)="edit(memory)"
                (deleteWanted)="remove(memory.id)"
                (digestWanted)="viewDigest($event)"
              />
            }
          </div>
        }
        <qt-list-pager [(page)]="page" [total]="total()" [pageSize]="pageSize" [disabled]="turning()" noun="memories" />
      </div>
    }

    @if (editing(); as target) {
      <qt-memory-editor [characterId]="characterId()" [memory]="target.memory" (closed)="editing.set(null)" (saved)="editing.set(null); fromTheTop()" />
    }
    @if (digest(); as memory) {
      <qt-modal
        title="The Digest"
        subtitle="The denser note that took this one’s place on the active shelf."
        maxWidth="xl"
        bodyClass="flex-1 overflow-y-auto p-6"
        footerClass="qt-dialog-footer-default flex justify-end"
        [dirty]="false"
        (closed)="digest.set(null)"
      >
        <qt-memory-card [memory]="memory" />
        <ng-container qtModalFooter>
          <button type="button" class="qt-button qt-button-secondary" (click)="digest.set(null)">Close</button>
        </ng-container>
      </qt-modal>
    }
    @if (maintaining()) {
      <qt-maintenance-dialog [characterId]="characterId()" (queued)="fromTheTop()" (closed)="maintaining.set(false)" />
    }
  `,
})
export class MemoryList {
  readonly characterId = input.required<string>();
  /** Reads the list again when it changes: an import or a bulk edit has rewritten memories. */
  readonly refreshKey = input(0);

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);

  protected readonly pageSize = MEMORIES_PER_PAGE;
  /** What the box holds; `search` follows once typing pauses, so a word is one request. */
  protected readonly typed = signal('');
  protected readonly search = signal('');
  protected readonly filters = signal({
    sortBy: 'createdAt' as SortBy,
    sortOrder: 'desc' as 'asc' | 'desc',
    sourceFilter: 'ALL' as Source,
    tierFilter: 'ALL' as Tier,
    keystoneOnly: false,
  });
  /** What is asked for but for the page. Everything asked is in the key, so a slow answer to an old term is not shown. */
  private readonly asked = computed(() => ({ characterId: this.characterId(), search: this.search(), ...this.filters() }));
  /** A page belongs to what was asked; another question starts at the first. */
  protected readonly page = linkedSignal({ source: this.asked, computation: () => 0 });

  protected readonly query = injectQuery(() => {
    const asked = this.asked();
    const page = this.page();
    return {
      queryKey: queryKeys.memories.list({ ...asked, page }),
      queryFn: ({ signal: abort }: { signal: AbortSignal }) => {
        const params = new URLSearchParams({
          characterId: asked.characterId,
          limit: String(MEMORIES_PER_PAGE),
          offset: String(page * MEMORIES_PER_PAGE),
          sortBy: asked.sortBy,
          sortOrder: asked.sortOrder,
        });
        if (asked.search) params.set('search', asked.search);
        if (asked.sourceFilter !== 'ALL') params.set('source', asked.sourceFilter);
        if (asked.tierFilter !== 'ALL') params.set('tier', asked.tierFilter);
        if (asked.keystoneOnly) params.set('keystone', 'true');
        return apiFetch<MemoryCharacterListResponse>(`/api/v1/memories?${params}`, { signal: abort });
      },
      placeholderData: keepPreviousData,
    };
  });
  protected readonly memories = computed(() => this.query.data()?.memories ?? NO_MEMORIES);
  protected readonly total = computed(() => this.query.data()?.totalCount ?? 0);
  protected readonly turning = computed(() => this.query.isPlaceholderData());
  protected readonly failure = computed(() => {
    const error = this.query.error();
    return error ? apiErrorMessage(error, 'Failed to fetch memories') : null;
  });

  protected readonly deletingId = signal<string | null>(null);
  /** The editor is open: on a memory, or on a new one. */
  protected readonly editing = signal<{ memory: MemoryWithTagDetails | null } | null>(null);
  protected readonly digest = signal<MemoryWithTagDetails | null>(null);
  protected readonly maintaining = signal(false);

  constructor() {
    effect((onCleanup) => {
      const typed = this.typed();
      const timer = setTimeout(() => this.search.set(typed), MEMORY_SEARCH_DEBOUNCE_MS);
      onCleanup(() => clearTimeout(timer));
    });
    let seen: number | null = null;
    effect(() => {
      const key = this.refreshKey();
      if (seen !== null && seen !== key) untracked(() => void this.refresh());
      seen = key;
    });
  }

  private refresh(): Promise<void> {
    return this.queryClient.invalidateQueries({ queryKey: queryKeys.memories.lists });
  }

  protected fromTheTop(): void {
    this.page.set(0);
    void this.refresh();
  }

  protected filter(patch: { sortBy?: string; sortOrder?: string; sourceFilter?: string; tierFilter?: string; keystoneOnly?: boolean }): void {
    this.filters.update((filters) => ({ ...filters, ...patch }) as typeof filters);
  }

  protected edit(memory: MemoryWithTagDetails | null): void {
    this.editing.set({ memory });
  }

  protected async remove(id: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'Tear this page from the Commonplace Book? The memory is gone for good once it is.',
      confirmLabel: 'Delete memory',
      tone: 'danger',
    });
    if (!confirmed) return;
    this.deletingId.set(id);
    try {
      const result = await fetchJson(`/api/v1/memories/${id}`, { method: 'DELETE' });
      if (!result.ok) throw new Error(result.error || 'Failed to delete memory');
      this.toasts.success('Memory deleted');
      // The next memory fills the gap; a page this emptied is left for the one before.
      const lastPage = Math.max(0, Math.ceil((this.total() - 1) / MEMORIES_PER_PAGE) - 1);
      this.page.set(Math.min(this.page(), lastPage));
      await this.refresh();
    } catch (err) {
      this.toasts.error(getErrorMessage(err, 'Failed to delete memory'));
    } finally {
      this.deletingId.set(null);
    }
  }

  protected async viewDigest(id: string): Promise<void> {
    const result = await fetchJson<{ memory?: MemoryWithTagDetails }>(`/api/v1/memories/${id}`);
    if (result.ok && result.data?.memory) this.digest.set(result.data.memory);
    else this.toasts.error(result.error || 'The digest could not be found');
  }
}
