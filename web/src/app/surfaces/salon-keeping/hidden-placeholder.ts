import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { Icon } from '../../ui/icon';

/**
 * What stands in for something quick-hide hides: the port of
 * `HiddenPlaceholder` (`components/quick-hide/hidden-placeholder.tsx`).
 */
@Component({
  selector: 'qt-hidden-placeholder',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <div class="flex items-center justify-center min-h-[200px]">
      <div class="flex flex-col items-center gap-3 rounded-lg border-2 border-dashed qt-border-default qt-bg-muted/30 px-6 py-8 text-center">
        <qt-icon name="eye-off" class="h-12 w-12 qt-text-secondary" />
        <div>
          <p class="qt-heading-4 qt-text">Hidden</p>
          @if (label(); as words) {
            <p class="text-sm qt-text-secondary">{{ words }}</p>
          }
        </div>
      </div>
    </div>
  `,
})
export class HiddenPlaceholder {
  readonly label = input<string>();
}
