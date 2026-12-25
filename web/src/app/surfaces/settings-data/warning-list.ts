import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** The amber box a data dialog lists its warnings in. */
@Component({
  selector: 'qt-data-warning-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="qt-bg-warning/20 border qt-border-warning/30 rounded-lg p-4">
      <p class="qt-label qt-text-warning mb-2">{{ heading() }} ({{ warnings().length }}):</p>
      <ul class="text-sm qt-text-warning space-y-1 max-h-40 overflow-y-auto">
        @for (warning of warnings(); track $index) {
          <li class="flex gap-2">
            <span class="flex-shrink-0">•</span>
            <span class="break-words">{{ warning }}</span>
          </li>
        }
      </ul>
    </div>
  `,
})
export class WarningList {
  readonly warnings = input.required<readonly string[]>();
  readonly heading = input('Warnings');
}
