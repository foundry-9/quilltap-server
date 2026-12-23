import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, effect, inject, Injector, input, output, signal, type OnInit } from '@angular/core';

import { Icon } from '../../ui/icon';
import type { HelpDocument } from './help-data';

/**
 * One category of the Guide: its heading, which folds, and its pages, the ones
 * about the screen in front first. The port of `HelpCategorySection`
 * (`components/help-chat/HelpCategorySection.tsx`).
 */
@Component({
  selector: 'qt-help-category-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  // The host is the category's box: the rule between two is drawn by `:last-child`.
  host: { class: 'qt-help-guide-category block' },
  template: `
    <button type="button" class="qt-help-guide-category-header" [attr.aria-expanded]="expanded()" (click)="expanded.set(!expanded())">
      <qt-icon name="chevron-right" [class]="'qt-help-guide-category-chevron' + (expanded() ? ' qt-help-guide-category-chevron-open' : '')" />
      <span class="qt-help-guide-category-label">{{ label() }}</span>
      <span class="qt-help-guide-category-badge">({{ documents().length }})</span>
    </button>
    @if (expanded()) {
      <div class="qt-help-guide-category-topics">
        @for (topic of topics(); track topic.slug) {
          <button
            type="button"
            class="qt-help-guide-topic"
            [class.qt-help-guide-topic-active]="topic.active"
            [class.whitespace-normal]="topic.snippet"
            (click)="chosen.emit(topic.slug)"
          >
            {{ topic.title }}
            @if (topic.snippet) {
              <span class="block text-xs mt-0.5 truncate" style="color: var(--deco-fg-muted)">{{ topic.snippet }}</span>
            }
          </button>
        }
      </div>
    }
  `,
})
export class HelpCategorySection implements OnInit {
  readonly label = input.required<string>();
  readonly documents = input.required<readonly HelpDocument[]>();
  readonly currentPageUrl = input.required<string>();
  /** Whether it starts open. */
  readonly defaultExpanded = input(false);
  /** Open it, and bring it into view: a search is on. */
  readonly forceExpanded = input(false);
  /** The words a search matched, by slug, for a page matched on its text and not its title. */
  readonly snippets = input<ReadonlyMap<string, string | null> | null>(null);
  readonly chosen = output<string>();

  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly expanded = signal(false);

  protected readonly topics = computed(() => {
    const here = this.currentPageUrl();
    const aboutHere = (one: HelpDocument) => (here.startsWith(one.url) ? -1 : 0);
    return [...this.documents()]
      .sort((a, b) => aboutHere(a) - aboutHere(b))
      .map(({ slug, title, url }) => ({
        slug,
        title,
        active: here === url || here.startsWith(`${url}/`),
        snippet: this.snippets()?.get(slug) ?? null,
      }));
  });

  constructor() {
    effect(() => {
      if (!this.forceExpanded()) return;
      this.expanded.set(true);
      afterNextRender(() => this.host.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), { injector: this.injector });
    });
  }

  ngOnInit(): void {
    if (this.defaultExpanded()) this.expanded.set(true);
  }
}
