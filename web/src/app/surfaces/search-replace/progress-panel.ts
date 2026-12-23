import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { RunProgress } from '@/lib/ui/search-replace/global-replace';

/** A replace under way: the class it is on, how far through, and Stop. The port of `ProgressPanel`. */
@Component({
  selector: 'qt-search-replace-progress',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section class="qt-panel p-4 flex flex-col gap-2" aria-label="Replacement progress">
      <!-- Only the step is announced; the progress bar carries the counts, and
           a live region that changed on every tick would never stop talking. -->
      <p class="qt-text">
        <span aria-live="polite">{{ progress().label ?? 'Starting the replacement…' }}</span><span aria-hidden="true">{{ counts() }}</span>
      </p>
      <div
        class="qt-progress"
        role="progressbar"
        aria-label="Records handled in this class"
        aria-valuemin="0"
        aria-valuemax="100"
        [attr.aria-valuenow]="percent()"
      >
        <div class="qt-progress-fill" [style.width.%]="percent()"></div>
      </div>
      @if (progress().total > 0 && progress().index > 0) {
        <p class="qt-text-xs qt-text-secondary">step {{ progress().index }} of {{ progress().total }}</p>
      }
      @if (reattached()) {
        <p class="qt-text-xs qt-text-secondary">
          This replacement was already under way when the page opened. Its terms are shown above.
        </p>
      }
      <div>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="stopping()" (click)="stopped.emit()">
          {{ stopping() ? 'Stopping…' : 'Stop' }}
        </button>
        @if (stopping()) {
          <p class="qt-text-xs qt-text-secondary mt-1" aria-live="polite">
            The replacement will stop after the record it is on. What it has already rewritten stays rewritten.
          </p>
        }
      </div>
    </section>
  `,
})
export class ProgressPanel {
  readonly progress = input.required<RunProgress>();
  /** A stop has been asked for; the run ends before its next record. */
  readonly stopping = input.required<boolean>();
  /** The run was already going when the page loaded. */
  readonly reattached = input.required<boolean>();
  /** Stop was pressed. */
  readonly stopped = output<void>();

  protected readonly percent = computed(() => {
    const { done, of } = this.progress();
    return of > 0 ? Math.min(100, Math.round((done / of) * 100)) : 0;
  });
  protected readonly counts = computed(() => {
    const { label, done, of } = this.progress();
    return label && of > 0 ? ` — ${done.toLocaleString('en-US')} of ${of.toLocaleString('en-US')}` : '';
  });
}
