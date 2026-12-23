import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { floatingLayerProps } from '@/lib/ui/floating-layer';

import { Icon } from '../../ui/icon';
import { FloatingConsoleState } from './floating-console-state';

/**
 * The Console's button, at the bottom left of the window above every dialog.
 * It shows and hides the floating Console, and is never disabled: with no
 * engine to be had, the Console says so. The port of `BrahmaConsoleLauncher`
 * (`components/brahma-console/BrahmaConsoleLauncher.tsx`).
 */
@Component({
  selector: 'qt-brahma-console-launcher',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      class="qt-brahma-launcher"
      [class.qt-brahma-launcher-active]="state.isOpen()"
      [attr.data-qt-floating-layer]="floatingLayer"
      [attr.title]="label()"
      [attr.aria-label]="label()"
      [attr.aria-pressed]="state.isOpen()"
      (click)="state.isOpen.set(!state.isOpen())"
    >
      <qt-icon name="brahma-console" class="qt-brahma-launcher-icon" />
    </button>
  `,
})
export class BrahmaConsoleLauncher {
  protected readonly state = inject(FloatingConsoleState);
  protected readonly floatingLayer = floatingLayerProps['data-qt-floating-layer'];
  protected readonly label = computed(() => (this.state.isOpen() ? 'Hide the Brahma Console' : 'Open the Brahma Console'));
}
