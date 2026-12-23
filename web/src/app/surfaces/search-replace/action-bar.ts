import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { GlobalSearchReplace } from './global-search-replace';

/** The tally of what would change, and the button that changes it. The port of `ActionBar`. */
@Component({
  selector: 'qt-search-replace-action-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="qt-panel flex flex-wrap items-center justify-between gap-4 p-4">
      <p class="qt-text" id="sr-summary">{{ tally() }}</p>
      <button
        type="button"
        class="qt-button qt-button-primary"
        [disabled]="!state.canReplace() || state.running()"
        aria-describedby="sr-summary"
        (click)="state.replace()"
      >Replace…</button>
    </div>
  `,
})
export class ActionBar {
  protected readonly state = inject(GlobalSearchReplace);

  protected readonly tally = computed(() => {
    if (!this.state.preview()) return 'Run a search first, and the tally of what would change will appear here.';
    const { occurrences, records, classes } = this.state.summary();
    if (occurrences === 0) return 'Nothing in the chosen classes would change.';
    return (
      `${occurrences.toLocaleString('en-US')} ${occurrences === 1 ? 'occurrence' : 'occurrences'} in ` +
      `${records.toLocaleString('en-US')} ${records === 1 ? 'record' : 'records'} across ` +
      `${classes} ${classes === 1 ? 'class' : 'classes'}.`
    );
  });
}
