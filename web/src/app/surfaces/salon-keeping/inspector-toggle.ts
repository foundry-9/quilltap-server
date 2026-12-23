import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { Icon } from '../../ui/icon';
import { shortcutKeys } from '../../workspace/shortcut';
import { SalonLlmLogs } from './llm-logs';

/** The toolbar's button for the LLM Inspector, while calls are logged. Its chord is answered by the panel's piece. */
@Component({
  selector: 'qt-inspector-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @if (llm.loggingEnabled()) {
      <button
        type="button"
        class="p-1.5 rounded transition-colors"
        [class]="llm.inspectorOpen() ? 'qt-bg-primary/15 qt-text-brand' : 'qt-text-secondary hover:qt-text'"
        title="LLM Inspector ({{ chord }})"
        aria-label="Toggle LLM Inspector"
        (click)="llm.toggleInspector()"
      >
        <qt-icon name="code" class="w-4 h-4" />
      </button>
    }
  `,
})
export class InspectorToggle {
  protected readonly llm = inject(SalonLlmLogs);
  protected readonly chord = shortcutKeys('salon.toggle-inspector');
}
