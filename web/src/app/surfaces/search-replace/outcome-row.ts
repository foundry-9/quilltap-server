import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { countOfTarget, findReplaceTarget } from '@/lib/search-replace/targets';
import type { TargetOutcome } from '@/lib/search-replace/types';

let nextId = 0;

/** What the replace did to one class of record. The port of `OutcomeRow`; the list item around it is the panel's. */
@Component({
  selector: 'qt-search-replace-outcome',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <p class="qt-text-label">{{ label() }}</p>
    <p class="qt-text-small">{{ changed() }}</p>
    @if (outcome().reembedded > 0) {
      <p class="qt-text-xs qt-text-secondary">{{ count(outcome().reembedded) }} re-embedded</p>
    }
    @if (outcome().reembedQueued > 0) {
      <p class="qt-text-xs qt-text-secondary">{{ count(outcome().reembedQueued) }} queued for re-embedding</p>
    }
    @for (note of outcome().notes; track $index) {
      <p class="qt-text-xs qt-text-secondary">{{ note }}</p>
    }
    @if (outcome().errorCount > 0) {
      <div class="mt-1">
        <p class="qt-text-small qt-text-destructive">{{ count(outcome().errorCount) }} {{ outcome().errorCount === 1 ? 'error' : 'errors' }}</p>
        @if (outcome().errors.length > 0) {
          <button
            type="button"
            class="qt-link qt-text-small"
            [attr.aria-expanded]="open()"
            [attr.aria-controls]="errorsId"
            (click)="open.set(!open())"
          >{{ open() ? 'Hide errors' : 'Show errors' }}</button>
          <ul [id]="errorsId" [hidden]="!open()" class="qt-text-small list-disc list-inside">
            @for (message of outcome().errors; track $index) {
              <li>{{ message }}</li>
            }
          </ul>
        }
      </div>
    }
  `,
})
export class OutcomeRow {
  readonly outcome = input.required<TargetOutcome>();

  protected readonly errorsId = `sr-outcome-${nextId++}-errors`;
  protected readonly open = signal(false);
  protected readonly label = computed(() => findReplaceTarget(this.outcome().id)?.label ?? this.outcome().id);
  protected readonly changed = computed(() => {
    const { id, recordsChanged, occurrences } = this.outcome();
    return `${countOfTarget(id, recordsChanged)} changed · ${this.count(occurrences)} ${occurrences === 1 ? 'occurrence' : 'occurrences'}`;
  });

  protected count(n: number): string {
    return n.toLocaleString('en-US');
  }
}
