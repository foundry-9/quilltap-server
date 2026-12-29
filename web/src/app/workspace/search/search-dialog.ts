import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { injectInfiniteQuery } from '@tanstack/angular-query';

import { CONVERSATION_SEARCH_MIN_QUERY, type ConversationSearchSource } from '@/lib/chat/conversation-search';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { ALL_SEARCH_TYPES } from '@/lib/schemas/search.types';
import type { SearchGroup, SearchResponse, SearchResult, SearchType } from '@/lib/schemas/search.types';
import { matchCount, notSearchedNote, resultListHasOptions, searchUrl } from '@/lib/ui/search';

import { Icon } from '../../ui/icon';
import { Modal, ModalTitle } from '../../ui/modal';
import { ConversationMatches } from './conversation-matches';
import { ResultNavigationCombobox, mintListboxId, resultNavigation } from './result-navigation';
import { SearchResults } from './search-results';
import { TYPE_LABELS_PLURAL } from './types';

export { searchUrl };

type CountsByType = Partial<Record<SearchType, number>>;

const ALL_TYPES = ALL_SEARCH_TYPES;
const CONVERSATION_LIMIT = 50;
const EMPTY_COUNTS: CountsByType = {};
const NO_GROUPS: SearchGroup[] = [];

/**
 * The search palette. A narrow window's search, and where "See all results" and
 * a group's "Show all N" lead.
 *
 * It sits near the top of the screen rather than centred, and keeps its
 * popover surface; the shell supplies the placement, focus, Escape and the
 * backdrop (an outside click closes). The filter chips choose the types; one
 * type alone is paged as the list is scrolled. "This conversation" is a
 * filter of its own beside the global types, drawn while a Salon is in front.
 *
 * The dialog stays mounted: it adopts `initialQuery` and `initialTypes` each
 * time it opens, and forgets its term when it closes.
 */
@Component({
  selector: 'qt-search-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalTitle, ConversationMatches, SearchResults, ResultNavigationCombobox],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [open]="open()"
      (closed)="closed.emit()"
      [dirty]="false"
      [headerless]="true"
      maxWidth="2xl"
      overlayClass="items-start pt-16 px-4 md:px-0"
      dialogClass="qt-bg-popover rounded-lg shadow-2xl overflow-hidden border-0"
      bodyClass="flex flex-col min-h-0"
    >
      <qt-modal-title titleClass="sr-only">Search</qt-modal-title>

      <!-- Search input -->
      <div class="p-4 border-b qt-border-default">
        <div class="relative">
          <qt-icon name="search" class="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 qt-text-secondary" />
          <input
            #input
            type="text"
            aria-label="Search"
            [value]="query()"
            (input)="onInput($event)"
            (keydown)="onKeyDown($event)"
            [qtResultNavigation]="navigation"
            placeholder="Search chats, characters, documents, tags, messages, memories..."
            class="w-full pl-10 pr-4 py-3 text-lg border-0 bg-transparent qt-text placeholder:qt-text-secondary focus:outline-none focus:ring-0"
          />
          @if (query()) {
            <button
              (click)="clear()"
              class="absolute right-3 top-1/2 -translate-y-1/2 p-1 qt-text-secondary hover:qt-text"
              aria-label="Clear search"
            >
              <qt-icon name="close" class="w-5 h-5" />
            </button>
          }
        </div>

        <!-- Type filters -->
        <div class="flex flex-wrap gap-2 mt-3">
          @if (conversation()) {
            <button
              type="button"
              (click)="includeConversation.set(!includeConversation())"
              [attr.aria-pressed]="includeConversation()"
              [class.qt-filter-chip-active]="includeConversation()"
              [class.qt-filter-chip]="!includeConversation()"
            >
              This conversation
            </button>
          }
          @for (type of allTypes; track type) {
            <button
              type="button"
              (click)="toggleType(type)"
              [attr.aria-pressed]="selectedTypes().includes(type)"
              [class.qt-filter-chip-active]="selectedTypes().includes(type)"
              [class.qt-filter-chip]="!selectedTypes().includes(type)"
            >{{ pluralLabels[type] }}{{ countLabel(type) }}</button>
          }
        </div>
      </div>

      <!-- Results -->
      <div
        #list
        [id]="listboxId"
        [attr.role]="hasOptions() ? 'listbox' : null"
        [attr.aria-label]="hasOptions() ? 'Search results' : null"
        class="max-h-[60cqh] overflow-y-auto"
        (scroll)="onScroll()"
      >
        @if (conversationResults(); as found) {
          <qt-conversation-matches
            [matches]="found.matches"
            [total]="found.total"
            [query]="query()"
            (selected)="selectConversationMatch($event)"
            [listboxId]="listboxId"
            [activeOptionId]="navigation.activeId()"
          />
          <div class="px-3 pt-2 pb-1 border-t qt-border-default qt-text-xs font-semibold uppercase tracking-wider">
            Everywhere
          </div>
        }
        @if (hasSearched()) {
          <qt-search-results
            [groups]="groups()"
            [query]="query()"
            [isLoading]="isLoading()"
            (resultClicked)="resultOpened.emit(); closed.emit()"
            [listboxId]="listboxId"
            [activeOptionId]="navigation.activeId()"
            [showAllOffered]="!singleType()"
            (showAll)="showAll($event)"
          />
          <!-- Loading more indicator -->
          @if (isLoadingMore()) {
            <div class="p-4 text-center">
              <div class="inline-block qt-spinner"></div>
            </div>
          }
          <!-- End of results indicator -->
          @if (singleType() && !isLoading() && !isLoadingMore() && groups().length > 0 && !hasMore()) {
            <div class="p-3 text-center qt-text-xs qt-text-secondary border-t qt-border-default">
              @if (groups()[0].capped) {
                Showing the first {{ groups()[0].total }} results. There are more: type more words to narrow the search.
              } @else {
                Showing all {{ groups()[0].total }} results
              }
            </div>
          }
        } @else {
          <div class="p-6 text-center qt-text-small">
            <p>Type at least 2 characters to search</p>
            <p class="qt-text-xs mt-1">Search across your chats, characters, messages, documents, tags, and memories</p>
          </div>
        }
      </div>

      @if (notSearched(); as note) {
        <p role="status" class="px-4 py-2 border-t qt-border-default qt-text-xs">{{ note }}</p>
      }

      <!-- Footer with keyboard shortcuts -->
      <div class="px-4 py-2 border-t qt-border-default qt-bg-muted qt-text-xs flex justify-between">
        <span>
          <kbd class="px-1.5 py-0.5 qt-bg-accent qt-text-on-accent rounded">↑</kbd>&ngsp;<kbd class="px-1.5 py-0.5 qt-bg-accent qt-text-on-accent rounded">↓</kbd> to move,
          <kbd class="px-1.5 py-0.5 qt-bg-accent qt-text-on-accent rounded">↵</kbd> to open
        </span>
        <span><kbd class="px-1.5 py-0.5 qt-bg-accent qt-text-on-accent rounded">Esc</kbd> to close</span>
      </div>
    </qt-modal>
  `,
})
export class SearchDialog {
  /** Whether the dialog is open. */
  readonly open = input.required<boolean>();
  /** The term the dialog opens with. */
  readonly initialQuery = input('');
  /** Pre-select specific types when opening the dialog. */
  readonly initialTypes = input<SearchType[]>();
  /** The open Salon chat, searched first behind a "This conversation" chip. */
  readonly conversation = input<ConversationSearchSource | null>(null);

  /** The dialog asks to close: the shell's Escape or backdrop, or a result was opened. */
  readonly closed = output<void>();
  /** A result was opened, sent just before `closed`. */
  readonly resultOpened = output<void>();
  /** An in-chat match was picked: the query, sent just before `closed`. */
  readonly conversationRevealed = output<string>();

  protected readonly allTypes = ALL_TYPES;
  protected readonly pluralLabels = TYPE_LABELS_PLURAL;
  protected readonly listboxId = mintListboxId('search-dialog-results');

  private readonly input = viewChild<ElementRef<HTMLInputElement>>('input');
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');

  protected readonly query = signal('');
  protected readonly selectedTypes = signal<SearchType[]>(ALL_TYPES);
  // The search on screen: set by the debounce, a filter toggle, Enter or an
  // initial query. It is the query key, so an answer for an earlier term or
  // filter set can never replace a newer one.
  private readonly submitted = signal<{ query: string; types: SearchType[] } | null>(null);
  private searchTimeout: ReturnType<typeof setTimeout> | null = null;
  /** The dialog has adopted its opening query and types for this opening. */
  private readonly initialized = signal(false);
  // "This conversation" is a filter of its own beside the global types; it is
  // on by default, and off when the dialog was opened to look at one type.
  protected readonly includeConversation = signal(true);
  private readonly trimmedQuery = computed(() => this.query().trim());
  protected readonly conversationResults = computed(() => {
    const conversation = this.conversation();
    const trimmed = this.trimmedQuery();
    return conversation && this.includeConversation() && trimmed.length >= CONVERSATION_SEARCH_MIN_QUERY
      ? conversation.search(trimmed, CONVERSATION_LIMIT)
      : null;
  });

  private readonly submittedQuery = computed(() => this.submitted()?.query ?? '');
  private readonly submittedTypes = computed(() => this.submitted()?.types ?? ALL_TYPES);
  protected readonly hasSearched = computed(() => this.submittedQuery().length >= 2);
  // One type is paged; several types come back as one page of groups.
  protected readonly singleType = computed(() => {
    const types = this.submittedTypes();
    return types.length === 1 ? types[0] : null;
  });

  private readonly search = injectInfiniteQuery(() => {
    const query = this.submittedQuery();
    const types = this.submittedTypes();
    const singleType = this.singleType();
    return {
      queryKey: queryKeys.uiSearch.results(query, types),
      queryFn: ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
        apiFetch<SearchResponse>(searchUrl(query, types, pageParam), { signal }),
      initialPageParam: 0,
      getNextPageParam: (lastPage: SearchResponse, pages: SearchResponse[]) => {
        if (!singleType || !lastPage.groups?.[0]?.hasMore) return undefined;
        return pages.reduce((n, page) => n + (page.groups?.[0]?.results.length ?? 0), 0);
      },
      enabled: this.open() && this.hasSearched(),
    };
  });

  private readonly pages = computed(() => this.search.data()?.pages);
  // Several types: the first page's groups. One type: its pages appended in
  // order, de-duplicated by id, as one group.
  protected readonly groups = computed<SearchGroup[]>(() => {
    const pages = this.pages();
    const singleType = this.singleType();
    if (!pages || pages.length === 0) return NO_GROUPS;
    if (!singleType) return pages[0].groups ?? NO_GROUPS;
    const seen = new Set<string>();
    const results: SearchResult[] = [];
    for (const page of pages) {
      for (const r of page.groups?.[0]?.results ?? []) {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          results.push(r);
        }
      }
    }
    const last = pages[pages.length - 1].groups?.[0];
    const total = last?.total ?? pages[0].groups?.[0]?.total ?? 0;
    const capped = (last ?? pages[0].groups?.[0])?.capped;
    return total > 0
      ? [{ type: singleType, total, results, hasMore: last?.hasMore ?? false, ...(capped ? { capped } : {}) }]
      : NO_GROUPS;
  });

  /** Whether the list holds an option: it is a listbox only then (an empty one has no valid children). */
  protected readonly hasOptions = computed(
    () => resultListHasOptions(this.conversationResults()?.matches.length ?? 0, this.groups().length),
  );
  private readonly countsByType = computed<CountsByType>(() => this.pages()?.[0]?.countsByType ?? EMPTY_COUNTS);
  /** What the search left out because it could not be read, in a line; each page says it afresh. */
  protected readonly notSearched = computed(() => {
    const latest = this.pages()?.at(-1);
    return latest && this.hasSearched() ? notSearchedNote(latest) : null;
  });
  protected readonly hasMore = computed(() => this.search.hasNextPage());
  protected readonly isLoading = computed(() => this.hasSearched() && this.search.isPending());
  protected readonly isLoadingMore = computed(() => this.search.isFetchingNextPage());

  // The rows on screen answer the term and filter in the box.
  private readonly resultsCurrent = computed(
    () =>
      this.hasSearched() &&
      this.submittedQuery() === this.query() &&
      this.submittedTypes().join(',') === this.selectedTypes().join(',') &&
      !!this.pages() &&
      !this.isLoading(),
  );

  protected readonly navigation = resultNavigation({
    list: () => this.list()?.nativeElement,
    listboxId: this.listboxId,
    isOpen: () => this.hasSearched() || !!this.conversationResults(),
    resetKey: () => `${this.query()}\u0000${this.submittedQuery()}\u0000${this.submittedTypes().join(',')}`,
    resultsCurrent: () => this.resultsCurrent(),
    searchNow: () => {
      this.cancelDebounce();
      if (this.query().length >= 2) {
        this.performSearch(this.query(), this.selectedTypes());
      }
    },
  });

  constructor() {
    effect(() => {
      const error = this.search.error();
      if (error) console.error('Search error', { error: error.message });
    });

    // Focus the input when the dialog opens, and adopt the initial query and types.
    effect(() => {
      const open = this.open();
      const initialQuery = this.initialQuery();
      const initialTypes = this.initialTypes();
      untracked(() => {
        if (open) {
          // Only on a fresh open.
          if (!this.initialized()) {
            if (initialQuery) this.query.set(initialQuery);
            // The initial types if given, otherwise every type.
            if (initialTypes && initialTypes.length > 0) {
              this.selectedTypes.set(initialTypes);
              this.includeConversation.set(false);
            } else {
              this.selectedTypes.set(ALL_TYPES);
              this.includeConversation.set(true);
            }
            this.initialized.set(true);
          }
          setTimeout(() => this.input()?.nativeElement.focus(), 100);
        } else {
          // Reset when closing. The dialog stays mounted, so a search still
          // waiting out its pause would otherwise submit the old term.
          this.cancelDebounce();
          this.query.set('');
          this.submitted.set(null);
          this.selectedTypes.set(ALL_TYPES);
          this.initialized.set(false);
        }
      });
    });

    // Search at once when the dialog opens with an initial query. Later
    // filter changes do not re-run it: the selected types are not followed.
    effect(() => {
      const initialQuery = this.initialQuery();
      const initialTypes = this.initialTypes();
      if (this.open() && initialQuery && initialQuery.length >= 2 && this.initialized() && !this.hasSearched()) {
        const typesToSearch =
          initialTypes && initialTypes.length > 0 ? initialTypes : untracked(() => this.selectedTypes());
        untracked(() => this.performSearch(initialQuery, typesToSearch));
      }
    });

    inject(DestroyRef).onDestroy(() => this.cancelDebounce());
  }

  /** Submit a search now (shorter than two characters clears it). */
  private performSearch(query: string, types: SearchType[]): void {
    this.submitted.set({ query, types });
  }

  private cancelDebounce(): void {
    if (this.searchTimeout) clearTimeout(this.searchTimeout);
  }

  /** The count beside a type's chip, once a search has counted it. */
  protected countLabel(type: SearchType): string {
    const count = this.countsByType()[type];
    if (count === undefined) return '';
    const capped = this.groups().find((group) => group.type === type)?.capped;
    return ` (${matchCount({ total: count, capped })})`;
  }

  /** Typing searches after a pause of 300 ms. */
  protected onInput(event: Event): void {
    const newQuery = (event.target as HTMLInputElement).value;
    this.query.set(newQuery);
    this.cancelDebounce();
    this.searchTimeout = setTimeout(() => {
      this.performSearch(newQuery, this.selectedTypes());
    }, 300);
  }

  protected clear(): void {
    this.query.set('');
    this.cancelDebounce();
    this.submitted.set(null);
    this.input()?.nativeElement.focus();
  }

  protected toggleType(type: SearchType): void {
    const selected = this.selectedTypes();
    const newTypes = selected.includes(type) ? selected.filter((t) => t !== type) : selected.concat(type);

    // Don't allow all types to be deselected
    if (newTypes.length === 0) return;

    this.selectedTypes.set(newTypes);

    // Re-search if we have a query
    if (this.query().length >= 2) {
      this.performSearch(this.query(), newTypes);
    }
  }

  /** Load the next page when the list is scrolled to within 100px of its end. */
  protected onScroll(): void {
    const container = this.list()?.nativeElement;
    if (!container) return;
    const { scrollTop, scrollHeight, clientHeight } = container;
    if (scrollHeight - scrollTop - clientHeight < 100) {
      this.loadMore();
    }
  }

  private loadMore(): void {
    if (!this.isLoadingMore() && this.hasMore()) {
      void this.search.fetchNextPage();
    }
  }

  protected selectConversationMatch(messageId: string): void {
    this.conversationRevealed.emit(this.trimmedQuery());
    this.conversation()?.reveal(messageId);
    this.closed.emit();
  }

  /** A group's "Show all N" row narrows the dialog to that type, paged. */
  protected showAll(type: SearchType): void {
    this.selectedTypes.set([type]);
    this.includeConversation.set(false);
    if (this.query().length >= 2) {
      this.performSearch(this.query(), [type]);
    }
    this.list()?.nativeElement.scrollTo?.({ top: 0 });
  }

  /** Arrow keys, Home, End and Enter move through and open the results; the shell owns Escape. */
  protected onKeyDown(event: KeyboardEvent): void {
    this.navigation.onKeyDown(event);
  }
}
