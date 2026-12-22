import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { WorkspaceTab } from '@/lib/workspace/types';

/**
 * What a tab shows while no lane has ported its surface: the tab's title, its
 * kind, and that it is not ported yet (spec 2 §5.5). It has no React
 * counterpart; cutover (C3) deletes it, when every kind has a view in
 * `WORKSPACE_VIEWS`.
 */
@Component({
  selector: 'qt-not-ported-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-page-container" data-testid="not-ported-pane" [attr.data-not-ported]="tab().kind">
      <h1 class="qt-heading-1">{{ tab().title }}</h1>
      <p class="qt-text-secondary">{{ notice() }}</p>
    </div>
  `,
})
export class NotPortedPane {
  readonly tab = input.required<WorkspaceTab>();
  protected readonly notice = computed(
    () => `This surface (tab kind "${this.tab().kind}") has not been ported to the Angular app yet.`,
  );
}
