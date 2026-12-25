import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { AvailableEntity } from '@/lib/ui/import-export/types';

import { Spinner } from '../../ui/spinner';
import { ErrorBox } from './error-box';

/** All of a kind, or the ones ticked. */
@Component({
  selector: 'qt-export-select-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorBox, Spinner],
  host: { class: 'contents' },
  template: `
    <div class="space-y-4">
      <div class="space-y-3">
        <label class="flex items-center gap-3 cursor-pointer">
          <input
            type="radio"
            name="scope"
            value="all"
            class="w-4 h-4"
            [checked]="scope() === 'all'"
            (change)="scopeChange.emit('all')"
          />
          <span class="font-medium qt-text">Export All</span>
        </label>
        <label class="flex items-center gap-3 cursor-pointer">
          <input
            type="radio"
            name="scope"
            value="selected"
            class="w-4 h-4"
            [checked]="scope() === 'selected'"
            (change)="scopeChange.emit('selected')"
          />
          <span class="font-medium qt-text">Select Specific</span>
        </label>
      </div>

      @if (error(); as message) {
        <qt-data-error-box [message]="message" />
      }

      @if (scope() === 'selected') {
        <div class="space-y-3 mt-4 pt-4 border-t qt-border-default">
          <input
            #search
            type="text"
            placeholder="Search entities..."
            aria-label="Search entities..."
            class="qt-input disabled:opacity-50"
            [value]="query()"
            (input)="queryChange.emit(search.value)"
          />

          @if (loading()) {
            <div class="flex justify-center py-6"><qt-spinner svgClass="w-6 h-6" /></div>
          } @else if (found().length === 0 && !error()) {
            <div class="text-center py-6 qt-text-secondary">No entities found</div>
          } @else {
            <div class="space-y-2 max-h-64 overflow-y-auto">
              @for (entity of found(); track entity.id) {
                <label class="flex items-center gap-3 p-2 hover:qt-bg-muted/50 rounded cursor-pointer">
                  <input
                    type="checkbox"
                    class="w-4 h-4"
                    [checked]="selectedIds().includes(entity.id)"
                    (change)="toggled.emit(entity.id)"
                  />
                  <span class="qt-text">{{ entity.name }}</span>
                </label>
              }
            </div>
          }

          <div class="text-sm qt-text-secondary pt-2">{{ selectedIds().length }} of {{ entities().length }} selected</div>
        </div>
      }
    </div>
  `,
})
export class ExportSelectStep {
  readonly scope = input.required<'all' | 'selected'>();
  readonly selectedIds = input.required<readonly string[]>();
  readonly entities = input.required<readonly AvailableEntity[]>();
  readonly loading = input.required<boolean>();
  /** Why the list could not be loaded. */
  readonly error = input.required<string | null>();
  readonly query = input.required<string>();

  readonly scopeChange = output<'all' | 'selected'>();
  readonly toggled = output<string>();
  readonly queryChange = output<string>();

  protected readonly found = computed(() => {
    const wanted = this.query().toLowerCase();
    return this.entities().filter((entity) => entity.name.toLowerCase().includes(wanted));
  });
}
