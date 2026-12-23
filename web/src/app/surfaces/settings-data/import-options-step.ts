import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { ConflictStrategy } from '@/lib/export/types';

let nextId = 0;

/** What happens to what is here already, and whether memories come too: the port of `ImportOptionsStep`. */
@Component({
  selector: 'qt-import-options-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="space-y-4">
      <div>
        <label [attr.for]="strategyId" class="block qt-label qt-text mb-2">Conflict Strategy</label>
        <select
          #choice
          class="qt-select"
          [id]="strategyId"
          [value]="strategy()"
          (change)="strategyChange.emit(asStrategy(choice.value))"
        >
          <option value="skip" [selected]="strategy() === 'skip'">Skip existing entities (default)</option>
          <option value="overwrite" [selected]="strategy() === 'overwrite'">Overwrite existing entities</option>
          <option value="duplicate" [selected]="strategy() === 'duplicate'">Import as duplicates</option>
        </select>
        <p class="qt-text-small qt-text-secondary mt-2">
          @switch (strategy()) {
            @case ('skip') { Existing entities will be kept unchanged. }
            @case ('overwrite') { Existing entities will be overwritten with imported versions. }
            @case ('duplicate') { Imported entities will be created with new IDs. }
          }
        </p>
      </div>

      @if (hasMemories()) {
        <label class="flex items-start gap-3 border qt-border-default rounded-lg p-4 cursor-pointer hover:qt-bg-muted/50">
          <input
            #tick
            type="checkbox"
            class="w-4 h-4 mt-1"
            [checked]="importMemories()"
            (change)="importMemoriesChange.emit(tick.checked)"
          />
          <div class="flex-1">
            <p class="font-medium qt-text">Import associated memories</p>
            <p class="qt-text-small qt-text-secondary mt-1">Memories will be included in the import</p>
          </div>
        </label>
      }
    </div>
  `,
})
export class ImportOptionsStep {
  readonly strategy = input.required<ConflictStrategy>();
  readonly importMemories = input.required<boolean>();
  readonly hasMemories = input.required<boolean>();

  readonly strategyChange = output<ConflictStrategy>();
  readonly importMemoriesChange = output<boolean>();

  protected readonly strategyId = `qt-import-strategy-${++nextId}`;

  /** The options are the only values there are. */
  protected asStrategy(value: string): ConflictStrategy {
    return value as ConflictStrategy;
  }
}
