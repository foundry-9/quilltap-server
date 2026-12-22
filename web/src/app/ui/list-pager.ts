import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input, model } from '@angular/core';

/**
 * Previous / Next paging for a list that fetches one page at a time: the
 * replacement for an infinite scroller that grows without end as you reach
 * the bottom. Renders nothing for a single page. The port of `ListPager`
 * (`components/ui/ListPager.tsx`).
 *
 * `page` is two-way: bind `[(page)]`, or `[page]` with `(pageChange)` where
 * the caller keeps the page itself.
 *
 * @example
 * <qt-list-pager [(page)]="page" [total]="total()" [pageSize]="50" [disabled]="fetching()" noun="conversations" />
 */
@Component({
  selector: 'qt-list-pager',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (pageCount() > 1) {
      <nav attr.aria-label="Pages of {{ noun() }}" class="flex flex-wrap items-center justify-between gap-2 py-2">
        <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="disabled() || page() <= 0" (click)="page.set(page() - 1)">← Previous</button>
        <span class="qt-text-small qt-text-secondary" aria-live="polite">{{ first() }}–{{ last() }} of {{ total() }} · page {{ page() + 1 }} of {{ pageCount() }}</span>
        <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="disabled() || page() >= pageCount() - 1" (click)="page.set(page() + 1)">Next →</button>
      </nav>
    }
  `,
})
export class ListPager {
  /** Zero-based current page. */
  readonly page = model.required<number>();
  /** Total items across every page. */
  readonly total = input.required<number>();
  readonly pageSize = input.required<number>();
  /** Disable both buttons (a fetch in flight). */
  readonly disabled = input(false, { transform: booleanAttribute });
  /** What the list holds, for the accessible label ("conversations"). */
  readonly noun = input.required<string>();

  protected readonly pageCount = computed(() => Math.max(1, Math.ceil(this.total() / this.pageSize())));
  protected readonly first = computed(() => this.page() * this.pageSize() + 1);
  protected readonly last = computed(() => Math.min(this.total(), (this.page() + 1) * this.pageSize()));
}
