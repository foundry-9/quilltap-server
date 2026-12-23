import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { SettingsCardPart } from '../shared/settings-card-part';

/**
 * The General State card: the way into the bottom tier of the state cascade, which
 * every chat sees unless a nearer tier sets the same key. The editor is lane L6's
 * (`StateEditorModal`). The port of `GeneralStateSettings`.
 */
@Component({
  selector: 'qt-general-state-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SettingsCardPart],
  host: { class: 'block' },
  template: `
    <div class="space-y-3">
      <p class="text-sm qt-text-secondary">
        General state is the instance-wide foundation of the state cascade — every chat sees it unless a chat, project, or group sets the same key.
      </p>
      <button type="button" class="qt-button qt-button-secondary" (click)="editing.set(true)">Edit General State</button>

      @if (editing()) {
        <qt-settings-card-part
          part="stateEditor"
          what="The state editor"
          dialog
          [inputs]="{ entityType: 'general' }"
          (said)="editing.set(false)"
        />
      }
    </div>
  `,
})
export class GeneralStateCard {
  protected readonly editing = signal(false);
}
