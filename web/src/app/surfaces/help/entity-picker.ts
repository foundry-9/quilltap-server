import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { findParamRoute } from '@/lib/help-guide/help-links';

import { injectCharactersList } from '../../data/characters-list';
import { injectProjects } from '../../data/projects';
import { Autofocus } from '../../ui/autofocus';
import { Icon } from '../../ui/icon';
import { injectLoadFailure } from '../../ui/load-failure';
import { injectChatChoices } from './help-data';

type Row = Record<string, unknown>;

/**
 * Which one? A help link may name a kind of page (`/aurora/:id?section=prompts`);
 * this lists the characters, chats or projects it could mean, and answers the
 * address of the one chosen.
 */
@Component({
  selector: 'qt-help-entity-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, Icon],
  // The host is the backdrop: a click on it, and not on the picker, cancels.
  host: { class: 'qt-help-entity-picker-backdrop', '(click)': 'clickedAway($event)' },
  template: `
    <div class="qt-help-entity-picker">
      <div class="qt-help-entity-picker-header">
        <span>Select a {{ route()?.entityLabel || 'item' }}</span>
        <button
          type="button"
          aria-label="Cancel"
          class="p-0.5 rounded qt-hover-accent qt-text-secondary transition-colors"
          (click)="cancelled.emit()"
        >
          <qt-icon name="close" class="w-3.5 h-3.5" />
        </button>
      </div>

      @if (items().length > 5) {
        <div class="px-2 pb-1">
          <input
            #box
            qtAutofocus
            type="text"
            aria-label="Filter list"
            class="qt-help-entity-picker-filter"
            [value]="filter()"
            [placeholder]="'Filter ' + kind() + 's...'"
            (input)="filter.set(box.value)"
          />
        </div>
      }

      <div class="qt-help-entity-picker-list">
        @if (loading()) {
          <div class="text-xs qt-text-secondary text-center py-3 italic">Loading...</div>
        } @else if (error()) {
          <div class="text-xs qt-text-destructive text-center py-3">{{ error() }}</div>
        } @else if (shown().length === 0) {
          <div class="text-xs qt-text-secondary text-center py-3">{{ filter() ? 'No matches' : 'No ' + kind() + 's found' }}</div>
        }
        @for (item of shown(); track item.id) {
          <button type="button" class="qt-help-entity-picker-item" (click)="choose(item.id)">{{ item.label }}</button>
        }
      </div>
    </div>
  `,
})
export class HelpEntityPicker {
  /** The address with its gap, such as `/aurora/:id?section=prompts`. */
  readonly urlTemplate = input.required<string>();
  /** The whole address, once one is chosen. */
  readonly chosen = output<string>();
  readonly cancelled = output<void>();

  protected readonly route = computed(() => findParamRoute(this.urlTemplate()));
  protected readonly kind = computed(() => this.route()?.entityLabel.toLowerCase() || 'item');
  private readonly source = computed(() => this.route()?.source);
  protected readonly filter = signal('');

  private readonly characters = injectCharactersList(undefined, () => ({ enabled: this.source() === 'characters' }));
  private readonly projects = injectProjects<Row>(() => ({ enabled: this.source() === 'projects' }));
  private readonly chats = injectChatChoices(() => this.source() === 'chats');
  private readonly list = computed((): { data: readonly unknown[] | undefined; loading: boolean; error: unknown } => {
    const source = this.source();
    const query = source === 'characters' ? this.characters : source === 'projects' ? this.projects : this.chats;
    return { data: query.data(), loading: query.isLoading(), error: query.error() };
  });

  private readonly failure = injectLoadFailure({ data: () => this.list().data, error: () => this.list().error }, 'The list to choose from', 'Failed to load');
  protected readonly loading = computed(() => this.list().loading);
  protected readonly error = computed(() => {
    if (!this.route()) return 'Unknown entity type';
    return this.failure();
  });
  protected readonly items = computed(() => {
    const route = this.route();
    const rows = (this.list().data ?? []) as Row[];
    return route ? rows.map((row) => ({ id: route.getId(row), label: route.getLabel(row) })) : [];
  });
  protected readonly shown = computed(() => {
    const wanted = this.filter().toLowerCase();
    return this.items().filter((item) => item.label.toLowerCase().includes(wanted));
  });

  protected clickedAway(event: Event): void {
    if (event.target === event.currentTarget) this.cancelled.emit();
  }

  protected choose(id: string): void {
    const route = this.route();
    if (route) this.chosen.emit(route.buildUrl(this.urlTemplate(), id));
  }
}
