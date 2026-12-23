import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { SettingsPersona } from '@/lib/settings/registry';

import { injectSubsystemInfo } from '../../theme/subsystem-info';
import { PersonaBadge } from './persona-badge';

/**
 * Whose settings alone are showing, with the way back to all of them: the
 * port of `LensBanner` (`app/settings/SettingsView.tsx`).
 */
@Component({
  selector: 'qt-settings-lens',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PersonaBadge],
  // A block, not `contents`: its parent spaces its children with margins, which a `contents` box cannot take.
  host: { class: 'block' },
  template: `
    <div class="qt-settings-lens-banner">
      <qt-persona-badge [persona]="persona()" />
      <div class="min-w-0 flex-1">
        <p class="font-medium">Showing only {{ info().name }}'s settings</p>
        <p class="qt-text-small qt-text-muted">{{ info().description }}</p>
      </div>
      <button type="button" class="qt-button-secondary qt-button-sm" (click)="cleared.emit()">Show everything</button>
    </div>
  `,
})
export class LensBanner {
  readonly persona = input.required<SettingsPersona>();
  readonly cleared = output<void>();

  protected readonly info = injectSubsystemInfo(() => this.persona());
}
