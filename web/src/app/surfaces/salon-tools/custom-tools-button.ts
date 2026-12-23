import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { Icon } from '../../ui/icon';
import { Tooltip } from '../../ui/tooltip';
import { SalonDialogs } from '../salon/salon-dialogs';

/** The wand in the composer's gutter, which opens Pascal's table: the port of `CustomToolsButton` (`components/chat/CustomToolsButton.tsx`) as the gutter mounts it. */
@Component({
  selector: 'qt-custom-tools-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Tooltip],
  host: { class: 'contents' },
  template: `
    <qt-tooltip content="Custom tools">
      <button
        type="button"
        class="qt-composer-gutter-button"
        aria-haspopup="dialog"
        aria-label="Custom tools"
        [disabled]="disabled()"
        (click)="chosen()(); dialogs.open('custom-tool')"
      >
        <qt-icon name="wand" class="w-5 h-5" />
      </button>
    </qt-tooltip>
  `,
})
export class CustomToolsButton {
  readonly disabled = input(false);
  /** The wand was chosen: the Tools sheet of a narrow chat closes. */
  readonly chosen = input<() => void>(() => {});
  protected readonly dialogs = inject(SalonDialogs);
}
