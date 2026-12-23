import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { DEFAULT_CUSTOM_TOOLS } from '@/lib/ui/settings/chat-settings-options';

import { Icon } from '../../../ui/icon';
import { WorkspaceService } from '../../../workspace/workspace.service';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { SettingsToggleRow } from '../shared/settings-toggle-row';

/**
 * The Custom Tools card: whether Pascal's own tools are offered to models, and
 * the way to his Workbench. The port of `CustomToolsSettings`.
 */
@Component({
  selector: 'qt-custom-tools-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-toggle-row
          heading="Custom tools"
          [checked]="settings.customTools ?? fallback"
          [disabled]="saving()"
          (toggled)="edits.set('customTools', $event)"
        >
          Permits Pascal to lay your own contrivances upon the baize, where any model at the table may reach for one of its own accord, and posts the little button in the composer&apos;s gutter for when you&apos;d rather call the play yourself. Unchecked, the croupier sweeps the lot out of sight: no model is offered them, the gutter button retires, and your contraptions wait — undisturbed and entirely intact — until you see fit to invite them back.
          <!-- A block of its own keeps the button on a line beneath the copy. -->
          <div>
            <button type="button" class="qt-button qt-button-secondary qt-button-sm mt-2" (click)="openWorkbench($event)">
              <qt-icon name="wrench" class="w-3.5 h-3.5" />
              Open Pascal&rsquo;s Workbench
            </button>
          </div>
        </qt-settings-toggle-row>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class CustomToolsCard extends ChatSettingsCard {
  private readonly workspace = inject(WorkspaceService);
  protected readonly fallback = DEFAULT_CUSTOM_TOOLS;

  /** The Workbench is reachable with the tools switched off too: writing one then is legitimate. */
  protected openWorkbench(event: Event): void {
    // The button sits inside the toggle's label, which a click would tick.
    event.preventDefault();
    this.workspace.openTab('custom-tools');
  }
}
