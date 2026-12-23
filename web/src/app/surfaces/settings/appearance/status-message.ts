import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { Icon } from '../../../ui/icon';

/** How an install, an export or a registry errand went. */
export interface Status {
  message: string;
  type: 'success' | 'error';
}

/**
 * The line that says how the last errand went, until it is dismissed: the
 * alert React writes out twice, in `ThemeSelector.tsx` and `ThemeBrowser.tsx`.
 */
@Component({
  selector: 'qt-theme-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  // A block, not `contents`: its parent spaces its children with margins, which a `contents` box cannot take.
  host: { class: 'block' },
  template: `
    <div
      class="qt-alert text-sm"
      [class]="alertClass()"
      [class.qt-alert-success]="status().type === 'success'"
      [class.qt-alert-error]="status().type === 'error'"
    >
      <div class="flex items-center justify-between">
        <span>{{ status().message }}</span>
        <button
          aria-label="Dismiss message"
          type="button"
          class="ml-2 text-current opacity-60 hover:opacity-100"
          (click)="dismissed.emit()"
        >
          <qt-icon name="close" class="w-4 h-4" />
        </button>
      </div>
    </div>
  `,
})
export class StatusMessage {
  readonly status = input.required<Status>();
  readonly alertClass = input('');
  readonly dismissed = output<void>();
}
