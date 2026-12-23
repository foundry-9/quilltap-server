import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { ExportEntityType } from '@/lib/export/types';
import { ENTITY_TYPE_LABELS, EXPORTABLE_TYPES } from '@/lib/ui/import-export/types';

/** What kind of thing to export: the port of `ExportTypeStep`. */
@Component({
  selector: 'qt-export-type-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="space-y-4">
      <p class="qt-text-small qt-text-secondary">Select the type of data you want to export.</p>
      <div class="space-y-2">
        @for (type of types; track type) {
          <label
            class="flex items-center p-4 border-2 rounded-lg cursor-pointer transition-colors"
            [class]="entityType() === type ? 'qt-border-primary qt-bg-primary/10' : 'qt-border-default qt-bg-default hover:qt-border-primary/50'"
          >
            <input
              type="radio"
              name="entity-type"
              class="w-4 h-4"
              [value]="type"
              [checked]="entityType() === type"
              (change)="entityTypeChange.emit(type)"
            />
            <span class="ml-3 font-medium qt-text">{{ labels[type] }}</span>
          </label>
        }
      </div>
    </div>
  `,
})
export class ExportTypeStep {
  readonly entityType = input.required<ExportEntityType | null>();
  readonly entityTypeChange = output<ExportEntityType>();

  protected readonly types = EXPORTABLE_TYPES;
  protected readonly labels = ENTITY_TYPE_LABELS;
}
