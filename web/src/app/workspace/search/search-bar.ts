import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { injectQuery, keepPreviousData } from '@tanstack/angular-query';

import { CONVERSATION_SEARCH_MIN_QUERY } from '@/lib/chat/conversation-search';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { SEARCH_PER_TYPE_PREVIEW } from '@/lib/schemas/search.types';
import type { SearchGroup, SearchResponse, SearchType } from '@/lib/schemas/search.types';

import { clickOutside } from '../../ui/click-outside';
import { Icon } from '../../ui/icon';
import { shortcut, shortcutKeys } from '../shortcut';
import { WorkspaceToolbar } from '../tab-toolbar';
import { ConversationMatches } from './conversation-matches';
import { ResultNavigationCombobox, mintListboxId, resultNavigation } from './result-navigation';
import { SearchDialog } from './search-dialog';
import { SearchResults } from './search-results';
import { notSearchedNote, resultListHasOptions } from '@/lib/ui/search';

const NO_GROUPS: SearchGroup[] = [];

/**
 * The page toolbar's search.
 *
 * A wide window shows the box with its results in a dropdown beneath; a
 * narrow one shows a button that opens the search dialog, which is also where
 * "See all results" and a group's "Show all N" lead. With a Salon in front,
 * the open conversation is searched first ("This conversation") and the term
 * is painted on its transcript for as long as it stays in the box.
 *
 * `search.focus` (Cmd+K on a Mac, Ctrl+K elsewhere) focuses the box on a wide
 * window and opens the dialog on a narrow one.
 */
@Component({
  selector: 'qt-search-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ConversationMatches, SearchResults, SearchDialog, ResultNavigationCombobox],
  host: { class: 'contents' },
  template: `
    <!-- Desktop inline search - hidden on mobile -->
    <div #container class="relative hidden md:block">
      <div class="relative">
        <qt-icon name="search" class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 qt-text-secondary" />
        <input
          #input
          type="text"
          [value]="query()"
          (input)="onInput($event)"
          (keydown)="onKeyDown($event)"
          (focus)="onFocus()"
          [placeholder]="conversation() ? 'Search this chat & all… (' + searchChord + ')' : 'Search... (' + searchChord + ')'"
          aria-label="Search"
          [qtResultNavigation]="navigation"
          class="qt-input w-48 lg:w-64 pl-9 pr-8 py-1.5 focus:border-transparent transition-all"
        />
        @if (query()) {
          <button
            type="button"
            (click)="clearAndFocus()"
            class="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 qt-text-secondary hover:qt-text"
            aria-label="Clear search"
          >
            <qt-icon name="close" class="w-4 h-4" />
          </button>
        }
      </div>

      <!-- Dropdown results -->
      @if (isOpen()) {
        <div class="absolute top-full left-0 mt-2 w-96 qt-bg-popover rounded-lg qt-shadow-lg border qt-border-default overflow-hidden z-50">
          <div
            #list
            [id]="listboxId"
            [attr.role]="hasOptions() ? 'listbox' : null"
            [attr.aria-label]="hasOptions() ? 'Search results' : null"
            class="max-h-96 overflow-y-auto"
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
                (resultClicked)="onResultClicked()"
                [listboxId]="listboxId"
                [activeOptionId]="navigation.activeId()"
                [showAllOffered]="true"
                (showAll)="openDialog(query(), [$event])"
              />
            } @else {
              <div class="p-4 text-center qt-text-small">Type at least 2 characters to search</div>
            }
          </div>
          @if (notSearched(); as note) {
            <p role="status" class="px-3 py-2 border-t qt-border-default qt-text-xs">{{ note }}</p>
          }
          @if (groups().length > 0) {
            <div class="px-3 py-2 border-t qt-border-default qt-bg-muted">
              <button (click)="openDialog(query(), undefined)" class="text-xs qt-text-brand hover:underline">
                See all results →
              </button>
            </div>
          }
        </div>
      }
    </div>

    <!-- Mobile search button - hidden on desktop -->
    <button
      (click)="openFreshDialog()"
      class="md:hidden p-2 qt-text-secondary qt-hover-accent rounded-md transition-colors"
      aria-label="Search"
    >
      <qt-icon name="search" class="w-5 h-5" />
    </button>

    <!-- Search dialog for mobile and "see all results" -->
    <qt-search-dialog
      [open]="dialogOpen()"
      (closed)="closeDialog()"
      (resultOpened)="onDialogResultOpened()"
      [initialQuery]="dialogInitialQuery()"
      [initialTypes]="dialogInitialTypes()"
      [conversation]="conversation()"
      (conversationRevealed)="onConversationRevealed($event)"
    />
  `,
})
export class SearchBar {
  private readonly injector = inject(Injector);
  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly input = viewChild<ElementRef<HTMLInputElement>>('input');
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  protected readonly listboxId = mintListboxId('search-bar-results');

  // Desktop inline search state
  protected readonly query = signal('');
  private readonly showDropdown = signal(false);
  // The search on screen, set by the debounce, Enter or focus. It is the query
  // key, so an answer for an earlier term can never replace a newer one.
  private readonly submittedQuery = signal('');
  protected readonly hasSearched = computed(() => this.submittedQuery().length >= 2);
  private searchTimeout: ReturnType<typeof setTimeout> | null = null;

  // Mobile dialog state
  protected readonly dialogOpen = signal(false);
  protected readonly dialogInitialQuery = signal('');
  protected readonly dialogInitialTypes = signal<SearchType[] | undefined>(undefined);

  // The open Salon chat, when there is one: searched first, and painted with
  // the query for as long as it stays in the box.
  protected readonly conversation = inject(WorkspaceToolbar).conversationSearch;
  private readonly trimmedQuery = computed(() => this.query().trim());
  protected readonly conversationResults = computed(() => {
    const conversation = this.conversation();
    const trimmed = this.trimmedQuery();
    return conversation && trimmed.length >= CONVERSATION_SEARCH_MIN_QUERY ? conversation.search(trimmed, 5) : null;
  });

  /** The shortcut's key, as this computer writes it. */
  protected readonly searchChord = shortcutKeys('search.focus');

  private readonly search = injectQuery(() => {
    const submitted = this.submittedQuery();
    return {
      queryKey: queryKeys.uiSearch.inline(submitted),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<SearchResponse>(
          `/api/v1/ui/search?q=${encodeURIComponent(submitted)}&perType=${SEARCH_PER_TYPE_PREVIEW}`,
          { signal },
        ),
      enabled: submitted.length >= 2,
      // The last answer stays up while the next term's is fetched, as it did.
      placeholderData: keepPreviousData,
    };
  });
  // With no term submitted the kept-previous answer is not this search's.
  protected readonly groups = computed(() =>
    this.hasSearched() ? (this.search.data()?.groups ?? NO_GROUPS) : NO_GROUPS,
  );

  /** What the search left out because it could not be read, in a line. */
  protected readonly notSearched = computed(() => {
    const answer = this.search.data();
    return answer && this.hasSearched() ? notSearchedNote(answer) : null;
  });

  /** Whether the list holds an option: it is a listbox only then (an empty one has no valid children). */
  protected readonly hasOptions = computed(
    () => resultListHasOptions(this.conversationResults()?.matches.length ?? 0, this.groups().length),
  );
  protected readonly isLoading = computed(() => this.hasSearched() && this.search.isFetching());

  protected readonly isOpen = computed(() => this.showDropdown() && (this.query().length >= 2 || this.hasSearched()));
  // The rows on screen answer the term in the box: it was submitted, and the
  // answer is its own rather than the previous term's kept on screen.
  private readonly resultsCurrent = computed(
    () =>
      this.hasSearched() &&
      this.submittedQuery() === this.query() &&
      !!this.search.data() &&
      !this.search.isPlaceholderData() &&
      !this.isLoading(),
  );

  protected readonly navigation = resultNavigation({
    list: () => this.list()?.nativeElement,
    listboxId: this.listboxId,
    isOpen: () => this.isOpen(),
    resetKey: () => `${this.query()}\u0000${this.submittedQuery()}`,
    resultsCurrent: () => this.resultsCurrent(),
    searchNow: () => {
      this.cancelDebounce();
      this.showDropdown.set(true);
      this.performSearch(this.query());
    },
    onOpen: () => this.showDropdown.set(true),
  });

  constructor() {
    // Paint the term on the open conversation; clear it when the term or the
    // conversation goes.
    effect((onCleanup) => {
      const conversation = this.conversation();
      if (!conversation) return;
      const trimmed = this.trimmedQuery();
      conversation.setHighlight(trimmed.length >= CONVERSATION_SEARCH_MIN_QUERY ? trimmed : null);
      onCleanup(() => conversation.setHighlight(null));
    });

    // 'search.focus' (Cmd+K on a Mac, Ctrl+K elsewhere; Primary keeps a Mac's
    // Ctrl+K, delete to end of line, for the text field). A wide window
    // focuses the bar; a narrow one opens the dialog.
    shortcut('search.focus', () => {
      if (window.innerWidth >= 768) {
        this.input()?.nativeElement.focus();
        this.showDropdown.set(true);
      } else {
        this.dialogOpen.set(true);
      }
    });

    // Close the dropdown on a press outside.
    clickOutside({
      element: () => this.container()?.nativeElement,
      onClickOutside: () => this.showDropdown.set(false),
    });

    effect(() => {
      const error = this.search.error();
      if (error) console.error('Inline search error', { error: error.message });
    });

    inject(DestroyRef).onDestroy(() => this.cancelDebounce());
  }

  /** A search for the term already on screen is asked again, not read from cache. */
  private performSearch(nextQuery: string): void {
    if (nextQuery.length < 2) {
      this.submittedQuery.set('');
      return;
    }
    if (nextQuery === this.submittedQuery()) {
      void this.search.refetch();
      return;
    }
    this.submittedQuery.set(nextQuery);
  }

  private cancelDebounce(): void {
    if (this.searchTimeout) clearTimeout(this.searchTimeout);
  }

  /** Typing searches after a pause of 300 ms. */
  protected onInput(event: Event): void {
    const newQuery = (event.target as HTMLInputElement).value;
    this.query.set(newQuery);
    this.showDropdown.set(true);
    this.cancelDebounce();
    this.searchTimeout = setTimeout(() => {
      this.performSearch(newQuery);
    }, 300);
  }

  private clearQuery(): void {
    this.cancelDebounce();
    this.query.set('');
    this.submittedQuery.set('');
  }

  protected clearAndFocus(): void {
    this.clearQuery();
    this.input()?.nativeElement.focus();
  }

  protected onResultClicked(): void {
    this.leaveBox();
    this.clearQuery();
  }

  // The dialog hands the focus back to the box when the box opened it (Enter on
  // a "Show all" row), so the box is left once the dialog has gone.
  protected onDialogResultOpened(): void {
    afterNextRender(() => this.leaveBox(), { injector: this.injector });
  }

  /**
   * A result was opened, so the box is done with the keyboard. Enter opens a row
   * without moving the focus, and a chat's composer takes the caret only when no
   * field holds it (#1027).
   */
  private leaveBox(): void {
    this.input()?.nativeElement.blur();
    this.showDropdown.set(false);
  }

  // A match in the open chat: scroll to it, and keep the query (and so the
  // highlight) in place so the next match is one click away.
  protected selectConversationMatch(messageId: string): void {
    this.conversation()?.reveal(messageId);
    this.showDropdown.set(false);
  }

  /**
   * Open the dialog on the bar's term: on one type from a group's "Show all N"
   * row, on every type from "See all results".
   */
  protected openDialog(query: string, types: SearchType[] | undefined): void {
    this.dialogInitialQuery.set(query);
    this.dialogInitialTypes.set(types);
    this.dialogOpen.set(true);
    this.showDropdown.set(false);
  }

  /** The narrow window's button: a fresh search. */
  protected openFreshDialog(): void {
    // Drop any query a previous in-chat pick left painted on the conversation.
    this.clearQuery();
    this.dialogInitialQuery.set('');
    this.dialogOpen.set(true);
  }

  protected closeDialog(): void {
    this.dialogOpen.set(false);
    this.dialogInitialQuery.set('');
    this.dialogInitialTypes.set(undefined);
  }

  // Carry the dialog's query back to the bar so the highlight it paints
  // outlives the dialog.
  protected onConversationRevealed(revealedQuery: string): void {
    this.query.set(revealedQuery);
    this.showDropdown.set(false);
  }

  /**
   * Arrow keys, Home, End and Enter move through and open the results. The
   * first Escape closes them; a second clears the term, and with it the
   * highlight in the conversation; a third leaves the box.
   */
  protected onKeyDown(event: KeyboardEvent): void {
    if (this.navigation.onKeyDown(event)) return;
    if (event.key === 'Escape') {
      if (this.showDropdown()) {
        this.showDropdown.set(false);
      } else if (this.query()) {
        this.clearQuery();
      } else {
        this.input()?.nativeElement.blur();
      }
    }
  }

  protected onFocus(): void {
    this.showDropdown.set(true);
    if (this.query().length >= 2) {
      this.performSearch(this.query());
    }
  }
}
