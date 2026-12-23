import { ChangeDetectionStrategy, Component } from '@angular/core';

import { DEFAULT_COMPOSER_DOC_REFERENCES } from '@/lib/ui/settings/chat-settings-options';

import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { SettingsToggleRow } from '../shared/settings-toggle-row';

/**
 * The Document References card: whether `#` opens the document menu.
 * The port of `ComposerDocReferencesSettings`.
 */
@Component({
  selector: 'qt-doc-references-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-toggle-row
          heading="Document references"
          [checked]="settings.composerDocReferences ?? fallback"
          [disabled]="saving()"
          (toggled)="edits.set('composerDocReferences', $event)"
        >
          Type <code>#</code> and part of a file name to point a character at a document in the Scriptorium. References already in your text are never affected.
        </qt-settings-toggle-row>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class DocReferencesCard extends ChatSettingsCard {
  protected readonly fallback = DEFAULT_COMPOSER_DOC_REFERENCES;
}
