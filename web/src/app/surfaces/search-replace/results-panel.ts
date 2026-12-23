import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { GlobalReplaceResult } from '@/lib/search-replace/types';

import { OutcomeRow } from './outcome-row';

/** What the replace did, class by class. The port of `ResultsPanel`. */
@Component({
  selector: 'qt-search-replace-results',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutcomeRow],
  host: { class: 'block' },
  template: `
    <section class="qt-card" aria-labelledby="sr-results-heading">
      <div class="qt-card-header">
        <h2 id="sr-results-heading" class="qt-card-title">The Ledger</h2>
      </div>
      <p class="qt-card-description mb-4" aria-live="polite">{{ account() }}</p>
      <div class="qt-card-body flex flex-col gap-3">
        <ul>
          @for (outcome of result().targets; track outcome.id) {
            <li class="py-3 border-b qt-border-default/60 last:border-b-0">
              <qt-search-replace-outcome [outcome]="outcome" />
            </li>
          }
        </ul>
        <div>
          <button type="button" class="qt-button qt-button-secondary" (click)="startedAgain.emit()">Start again</button>
        </div>
      </div>
    </section>
  `,
})
export class ResultsPanel {
  readonly result = input.required<GlobalReplaceResult>();
  /** Start again was pressed. */
  readonly startedAgain = output<void>();

  protected readonly account = computed(() => {
    const { totalOccurrences, totalRecordsChanged, totalErrors, durationMs, stopped } = this.result();
    const errors = totalErrors > 0 ? `, with ${totalErrors.toLocaleString('en-US')} ${totalErrors === 1 ? 'error' : 'errors'}` : '';
    return (
      `${totalOccurrences.toLocaleString('en-US')} ${totalOccurrences === 1 ? 'occurrence' : 'occurrences'} replaced in ` +
      `${totalRecordsChanged.toLocaleString('en-US')} ${totalRecordsChanged === 1 ? 'record' : 'records'}${errors}` +
      `, in ${(durationMs / 1000).toFixed(1)} seconds.` +
      (stopped ? ' The replacement was stopped before it finished; the rest was left as it was.' : '')
    );
  });
}
