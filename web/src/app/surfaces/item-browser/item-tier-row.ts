import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { pluralize, type BrowserOrigin } from '@/lib/folder-browser/view';

import { Icon } from '../../ui/icon';

/**
 * A tier row in a character's browser: a shared store the character borrows
 * from (a group, a project, Quilltap General), entered like a folder. The
 * port of `ItemTierRow` (`components/item-browser/ItemTierRow.tsx`).
 */
@Component({
  selector: 'qt-item-tier-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  // A block, not `contents`: the list spaces its direct children.
  host: { class: 'block' },
  template: `
    <button
      type="button"
      class="qt-card-interactive w-full py-2 px-3 flex items-center gap-2 text-left"
      (click)="opened.emit()"
      [attr.data-testid]="testId()"
    >
      <qt-icon name="folder" class="w-4 h-4 qt-text-secondary" />
      <span class="text-sm qt-text flex-1 min-w-0 truncate">{{ label() }}</span>
      <span class="qt-badge qt-badge-wardrobe-shared">{{ chip() }}</span>
      <span class="qt-text-xs qt-text-secondary">{{ count() }}</span>
    </button>
  `,
})
export class ItemTierRow {
  readonly label = input.required<string>();
  readonly scope = input.required<BrowserOrigin['scope']>();
  readonly itemCount = input.required<number>();
  /** `data-testid`, e.g. `wardrobe-tier-row`. */
  readonly testId = input.required<string>();
  /** The noun counted, e.g. `item`. */
  readonly countNoun = input('item');

  readonly opened = output<void>();

  protected readonly chip = computed(() =>
    this.scope() === 'general' ? 'Shared' : this.scope() === 'project' ? 'Project' : 'Group',
  );
  protected readonly count = computed(() => pluralize(this.itemCount(), this.countNoun()));
}
