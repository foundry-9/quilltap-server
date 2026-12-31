import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { ChatListResponse, ChatListRow } from '@/lib/api/contract/responses/chats';
import { storeMayBeRead, type StoreReading } from '@/lib/mount-index/capabilities';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { contextItemKey, type PendingContextItem } from '@/lib/ui/brahma-console/context-chips';
import { compareTitles } from '@/lib/utils/title-sort';

import { injectDocumentStores } from '../../data/document-stores';
import { injectProjects } from '../../data/projects';
import { mintDialogId } from '../../ui/dialog-focus';
import { injectLoadFailure } from '../../ui/load-failure';
import { Modal, ModalFooter } from '../../ui/modal';

const SEARCH_DELAY_MS = 250;

interface NamedRow {
  id: string;
  name: string;
  storeType?: string;
}

/** A source that may be picked. */
interface SourceRow {
  key: string;
  item: PendingContextItem;
  detail: string;
}

const rowOf = (item: PendingContextItem, detail = ''): SourceRow => ({ key: contextItemKey(item.ref), item, detail });

function lastStirred(iso: string | null): string {
  if (!iso) return '';
  const when = new Date(iso);
  return Number.isNaN(when.getTime()) ? '' : `last stirred ${when.toLocaleDateString()}`;
}

function conversationRow(chat: ChatListRow): SourceRow {
  const cast = chat.participants.flatMap((seat) => seat.character?.name ?? []).join(', ');
  const item: PendingContextItem = { ref: { kind: 'chat', id: chat.id }, label: chat.title || 'Untitled conversation' };
  if (cast) item.detail = cast;
  return rowOf(item, [cast, lastStirred(chat.lastMessageAt ?? chat.updatedAt)].filter(Boolean).join(' · '));
}

const byName = (a: NamedRow, b: NamedRow): number => compareTitles(a.name, b.name);

/**
 * "Add to the Context": the conversations, projects and stores a piece may draw
 * upon, and Quilltap General. What is picked comes back with its name, so its
 * chip needs no read of its own. Mount it while it is open.
 */
@Component({
  selector: 'qt-console-context-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <ng-template #list let-rows let-height="height">
      <ul [class]="height">
        @for (row of rows; track row.key) {
          @let already = existingKeys().has(row.key);
          <li class="flex items-start gap-2 py-1">
            <input type="checkbox" class="mt-1" [id]="id + row.key" [checked]="already || picked().has(row.key)" [disabled]="already" (change)="toggle(row)" />
            <label [attr.for]="id + row.key" class="min-w-0 flex-1 cursor-pointer">
              <span class="block truncate text-sm">{{ row.item.label }}{{ already ? ' (already named)' : '' }}</span>
              @if (row.detail) {
                <span class="block truncate text-xs qt-text-secondary">{{ row.detail }}</span>
              }
            </label>
          </li>
        }
      </ul>
    </ng-template>
    <ng-template #failed let-message>
      <p class="text-sm qt-text-destructive" role="alert">{{ message }}</p>
    </ng-template>

    <qt-modal
      title="Add to the Context"
      subtitle="Name the sources the piece should draw upon. The engine consults what it needs; nothing is read in advance."
      maxWidth="2xl"
      overlayClass="qt-console-modal-layer"
      [dirty]="false"
      (closed)="closed.emit()"
    >
      <div class="flex flex-col gap-5">
        <section [attr.aria-labelledby]="id + 'conversations'">
          <h3 [id]="id + 'conversations'" class="qt-label mb-1">Conversations</h3>
          <label [attr.for]="id + 'search'" class="sr-only">Search conversations by title</label>
          <input #search type="search" class="qt-input w-full mb-2" placeholder="Search by title…" [id]="id + 'search'" [value]="query()" (input)="query.set(search.value)" />
          @if (chats.isLoading()) {
            <p class="text-sm qt-text-secondary">Leafing through the ledgers…</p>
          } @else if (chats.data()) {
            @if (conversations().length === 0) {
              <p class="text-sm qt-text-secondary">No conversation answers to that description.</p>
            } @else {
              <ng-container [ngTemplateOutlet]="list" [ngTemplateOutletContext]="{ $implicit: conversations(), height: 'max-h-56 overflow-y-auto' }" />
            }
          } @else {
            <ng-container [ngTemplateOutlet]="failed" [ngTemplateOutletContext]="{ $implicit: chatsFailure() }" />
          }
        </section>

        <section [attr.aria-labelledby]="id + 'projects'">
          <h3 [id]="id + 'projects'" class="qt-label mb-1">Projects</h3>
          @if (projects.isLoading()) {
            <p class="text-sm qt-text-secondary">Fetching the projects…</p>
          } @else if (projects.data()) {
            @if (projectRows().length === 0) {
              <p class="text-sm qt-text-secondary">No projects on the books.</p>
            } @else {
              <ng-container [ngTemplateOutlet]="list" [ngTemplateOutletContext]="{ $implicit: projectRows(), height: 'max-h-40 overflow-y-auto' }" />
            }
          } @else {
            <ng-container [ngTemplateOutlet]="failed" [ngTemplateOutletContext]="{ $implicit: failure(projects.error(), 'The projects could not be read.') }" />
          }
        </section>

        <section [attr.aria-labelledby]="id + 'stores'">
          <h3 [id]="id + 'stores'" class="qt-label mb-1">Document stores</h3>
          @if (stores.isLoading()) {
            <p class="text-sm qt-text-secondary">Fetching the stores…</p>
          } @else if (stores.data()) {
            @if (storeRows().length === 0) {
              <p class="text-sm qt-text-secondary">No document stores to hand.</p>
            } @else {
              <ng-container [ngTemplateOutlet]="list" [ngTemplateOutletContext]="{ $implicit: storeRows(), height: 'max-h-40 overflow-y-auto' }" />
            }
          } @else {
            <ng-container [ngTemplateOutlet]="failed" [ngTemplateOutletContext]="{ $implicit: failure(stores.error(), 'The document stores could not be read.') }" />
          }
        </section>

        <section [attr.aria-labelledby]="id + 'general'">
          <h3 [id]="id + 'general'" class="qt-label mb-1">Quilltap General</h3>
          <ng-container [ngTemplateOutlet]="list" [ngTemplateOutletContext]="{ $implicit: GENERAL, height: '' }" />
        </section>
      </div>

      <ng-container qtModalFooter>
        <div class="flex justify-end gap-2">
          <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
          <button type="button" class="qt-button-primary" [disabled]="picked().size === 0" (click)="add()">
            Add {{ picked().size || '' }}
          </button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class ConsoleContextDialog {
  /** What is in the context already: shown checked, and not to be picked again. */
  readonly existingKeys = input.required<ReadonlySet<string>>();
  readonly closed = output<void>();
  readonly added = output<PendingContextItem[]>();

  /** Two Consoles may each have this open. */
  protected readonly id = `${mintDialogId()}-`;
  protected readonly GENERAL = [rowOf({ ref: { kind: 'general' }, label: 'Quilltap General' }, 'The instance-wide store')];
  protected readonly failure = apiErrorMessage;

  protected readonly query = signal('');
  private readonly asked = signal('');
  protected readonly picked = signal<ReadonlyMap<string, PendingContextItem>>(new Map());

  protected readonly chats = injectQuery(() => {
    const q = this.asked();
    return {
      queryKey: queryKeys.chats.list({ includeAutonomous: true, q }),
      queryFn: ({ signal }: { signal: AbortSignal }) => {
        const params = new URLSearchParams({ includeAutonomous: 'true', limit: '50' });
        if (q) params.set('q', q);
        return apiFetch<ChatListResponse>(`/api/v1/chats?${params.toString()}`, { signal });
      },
    };
  });
  protected readonly chatsFailure = injectLoadFailure(this.chats, 'The list of conversations', 'The conversations could not be read.');
  protected readonly projects = injectProjects<NamedRow>();
  protected readonly stores = injectDocumentStores<NamedRow & StoreReading>();

  protected readonly conversations = computed(() =>
    (this.chats.data()?.chats ?? []).filter((chat) => chat.chatType === 'salon' || chat.chatType === 'autonomous').map(conversationRow),
  );
  protected readonly projectRows = computed(() =>
    [...(this.projects.data() ?? [])].sort(byName).map(({ id, name }) => rowOf({ ref: { kind: 'project', id }, label: name })),
  );
  protected readonly storeRows = computed(() =>
    (this.stores.data() ?? [])
      .filter(storeMayBeRead)
      .sort(byName)
      .map(({ id, name, storeType }) => rowOf({ ref: { kind: 'store', id }, label: name }, storeType === 'character' ? 'character vault' : '')),
  );

  constructor() {
    effect((onCleanup) => {
      const q = this.query().trim();
      const timer = setTimeout(() => this.asked.set(q), SEARCH_DELAY_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected add(): void {
    this.added.emit([...this.picked().values()]);
  }

  protected toggle({ key, item }: SourceRow): void {
    this.picked.update((before) => {
      const next = new Map(before);
      if (!next.delete(key)) next.set(key, item);
      return next;
    });
  }
}
