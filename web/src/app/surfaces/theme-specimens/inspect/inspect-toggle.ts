import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { Icon } from '../../../ui/icon';
import { InspectService } from './inspect.service';

/**
 * The "Inspect" toggle, in the Atelier and in the specimen gallery. Turns
 * inspect mode on and off; Escape also turns it off. The port of
 * `components/theme-inspect/InspectToggle.tsx`.
 */
@Component({
  selector: 'qt-inspect-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      [class]="buttonClass()"
      [class.qt-button-primary]="on()"
      [class.qt-button-secondary]="!on()"
      [attr.aria-pressed]="on()"
      [attr.title]="on() ? 'Stop inspecting (Escape)' : 'Point at anything in Quilltap to see its hook and tokens'"
      (click)="inspector.setActive(!on())"
    >
      <qt-icon name="search" class="w-4 h-4" />
      <span class="ml-1">{{ on() ? 'Inspecting' : 'Inspect' }}</span>
    </button>
  `,
})
export class InspectToggle {
  readonly buttonClass = input('qt-button qt-button-sm');

  protected readonly inspector = inject(InspectService);
  protected readonly on = this.inspector.active;
}
