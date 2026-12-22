import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { ACTIVITY_CHIPS, isActivityKind, type ActivityKind } from '@/lib/background-jobs/activity-kinds';

export type KindFilter = ActivityKind | 'all';

/** The filter a deep link's `kind` asks for: a known kind, else All. */
export function kindFilterFrom(value: string | null | undefined): KindFilter {
  return isActivityKind(value) ? value : 'all';
}

let nextId = 0;

/**
 * The Tasks Queue's kind filter: All, then the five activity kinds by their
 * plain names (`ACTIVITY_CHIPS`), the same grouping the toolbar chips count.
 * A select shows the chosen name, so a touch screen (no tooltips) still says
 * what the list is filtered to. The port of `TaskKindFilter`
 * (`components/tools/tasks-queue/TaskKindFilter.tsx`).
 *
 * @example
 * <qt-task-kind-filter [value]="kindFilter()" (changed)="kindFilter.set($event)" />
 */
@Component({
  selector: 'qt-task-kind-filter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="flex items-center gap-2">
      <label [attr.for]="id" class="qt-text-small">Kind of work</label>
      <select [id]="id" class="qt-select" (change)="choose($event)">
        <option value="all" [selected]="value() === 'all'">All</option>
        @for (chip of chips; track chip.kind) {
          <option [value]="chip.kind" [selected]="value() === chip.kind">{{ chip.name }}</option>
        }
      </select>
    </div>
  `,
})
export class TaskKindFilter {
  /** The kind the list is filtered to. */
  readonly value = input.required<KindFilter>();
  /** Another kind was chosen. */
  readonly changed = output<KindFilter>();

  protected readonly chips = ACTIVITY_CHIPS;
  protected readonly id = `qt-task-kind-filter-${++nextId}`;

  protected choose(event: Event): void {
    this.changed.emit(kindFilterFrom((event.target as HTMLSelectElement).value));
  }
}
