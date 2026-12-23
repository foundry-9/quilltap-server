import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, linkedSignal, signal, untracked, viewChild } from '@angular/core';

import { EXCLUDED_DOCUMENTS, HELP_CATEGORIES, getCategoryForUrl } from '@/lib/help-guide/categories';

import { Icon } from '../../ui/icon';
import { injectWorkspaceNavigate } from '../../workspace/workspace-navigate';
import { HelpCategorySection } from './category-section';
import { HelpState } from './help-state';
import { injectHelpChatCount, injectHelpIndex, injectHelpTextSearch, type HelpDocument } from './help-data';
import { HelpTopicReader, type HelpPageTurn } from './topic-reader';
import { HelpWelcomeCard } from './welcome-card';

/** A page being read, or one Back returns to. */
interface Reading {
  slug: string;
  categoryLabel: string;
  startAt?: number;
}

/** Keystroke settling time before the text search is asked of the server. */
const SEARCH_DEBOUNCE_MS = 200;

/** Back's words for a page: its category, or "Guide" for one no category lists. */
function categoryLabelFor(slug: string): string {
  return HELP_CATEGORIES.find((category) => category.documents.includes(slug))?.label || 'Guide';
}

/**
 * The Guide: the help pages by category, a search over them, and the reader.
 * The port of `HelpGuideTab` and `HelpGuideSearch`
 * (`components/help-chat/HelpGuideTab.tsx`, `HelpGuideSearch.tsx`). A title is
 * matched here, on the first keystroke; the pages' text is searched by the
 * server once typing settles.
 */
@Component({
  selector: 'qt-help-guide-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HelpCategorySection, HelpTopicReader, HelpWelcomeCard, Icon],
  host: { class: 'contents' },
  template: `
    <div class="qt-help-guide-deco flex flex-col h-full">
      @if (reading(); as page) {
        <qt-help-topic-reader
          [slug]="page.slug"
          [categoryLabel]="page.categoryLabel"
          [startAt]="page.startAt"
          (back)="goBack()"
          (turned)="turnTo($event)"
          (navigated)="navigate($event)"
        />
      } @else {
        <div class="flex-shrink-0 p-3 pb-0">
          <div class="qt-help-guide-search">
            <qt-icon name="search" class="qt-help-guide-search-icon" />
            <input
              #box
              type="text"
              placeholder="Search topics..."
              class="qt-help-guide-search-input"
              aria-label="Search help topics"
              [value]="search()"
              (input)="search.set(box.value)"
            />
            @if (search()) {
              <button type="button" class="qt-help-guide-search-clear" aria-label="Clear search" (click)="clearSearch()">
                <qt-icon name="close" class="w-3.5 h-3.5" />
              </button>
            }
          </div>
        </div>

        <div class="flex-1 overflow-y-auto p-3">
          @if (index.isPending() || count.isPending()) {
            <div class="qt-loading-state" style="color: var(--deco-fg-muted)">Loading guide...</div>
          } @else {
            @if (greets()) {
              <qt-help-welcome-panel (chosen)="open($event)" />
            }
            @for (category of categories(); track category.id) {
              <qt-help-category-section
                [label]="category.label"
                [documents]="category.pages"
                [currentPageUrl]="help.currentPageUrl()"
                [defaultExpanded]="category.id === hereCategory() && !search()"
                [forceExpanded]="!!search()"
                [snippets]="textHits()"
                (chosen)="open($event, category.label)"
              />
            }
            @if (categories().length === 0 && search()) {
              <div class="text-center py-6" style="color: var(--deco-fg-muted)">No topics match “{{ search() }}”</div>
            }
          }
        </div>
      }
    </div>
  `,
})
export class HelpGuideTab {
  protected readonly help = inject(HelpState);
  protected readonly navigate = injectWorkspaceNavigate();
  protected readonly index = injectHelpIndex();
  protected readonly count = injectHelpChatCount();
  private readonly box = viewChild<ElementRef<HTMLInputElement>>('box');

  /** The page open in the reader: the one last asked for, until a person goes elsewhere. */
  protected readonly reading = linkedSignal<ReturnType<HelpState['topicRequest']>, Reading | null>({
    source: this.help.topicRequest,
    computation: (request, previous) =>
      request ? { slug: request.slug, categoryLabel: categoryLabelFor(request.slug) } : (previous?.value ?? null),
  });
  /** The pages Back returns to, the latest last. */
  private history: Reading[] = [];

  protected readonly search = signal('');
  /** What the server was last asked, once typing settles. */
  private readonly settled = signal('');
  private readonly textSearch = injectHelpTextSearch(this.settled);
  /** The pages whose text holds what is in the box now; null until the server has said. */
  protected readonly textHits = computed((): ReadonlyMap<string, string | null> | null => {
    const found = this.textSearch.data();
    if (!found || this.settled() !== this.search().trim()) return null;
    return new Map((found.matches ?? []).map((match) => [match.slug, match.snippet ?? null]));
  });

  protected readonly hereCategory = computed(() => getCategoryForUrl(this.help.currentPageUrl()));
  protected readonly greets = computed(() => {
    const count = this.count.data()?.count ?? null;
    return count !== null && count < 3 && !this.search();
  });
  private readonly pages = computed(
    () => new Map((this.index.data()?.documents ?? []).filter((page) => !EXCLUDED_DOCUMENTS.includes(page.slug)).map((page) => [page.slug, page])),
  );
  protected readonly categories = computed(() => {
    const all = HELP_CATEGORIES.map(({ id, label, documents }) => ({
      id,
      label,
      pages: documents.map((slug) => this.pages().get(slug)).filter((page): page is HelpDocument => page !== undefined),
    }));
    if (!this.search().trim()) return all;
    const wanted = this.search().toLowerCase();
    const hits = this.textHits();
    return all
      .map((category) => ({ ...category, pages: category.pages.filter((page) => page.title.toLowerCase().includes(wanted) || hits?.has(page.slug)) }))
      .filter((category) => category.pages.length > 0);
  });

  constructor() {
    // A page asked for starts a history of its own: Back from it goes to the list.
    effect(() => {
      if (this.help.topicRequest()) this.history = [];
    });
    effect((onCleanup) => {
      const query = this.search().trim();
      if (query.length < 2) return;
      const timer = setTimeout(() => this.settled.set(query), SEARCH_DEBOUNCE_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected open(slug: string, categoryLabel = categoryLabelFor(slug)): void {
    this.history = [];
    this.reading.set({ slug, categoryLabel });
  }

  protected turnTo({ slug, scrollTop }: HelpPageTurn): void {
    const from = untracked(this.reading);
    if (from) this.history.push({ ...from, startAt: scrollTop });
    this.reading.set({ slug, categoryLabel: categoryLabelFor(slug) });
  }

  protected goBack(): void {
    this.reading.set(this.history.pop() ?? null);
  }

  protected clearSearch(): void {
    this.search.set('');
    this.box()?.nativeElement.focus();
  }
}
