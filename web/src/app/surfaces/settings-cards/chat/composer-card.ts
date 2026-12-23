import { ChangeDetectionStrategy, Component } from '@angular/core';

import { DEFAULT_COMPOSER_EMOJI, DEFAULT_COMPOSER_SPELLCHECK, DEFAULT_COMPOSER_UNICODE, DEFAULT_IMPERSONATION_VOICE_MODE, type ImpersonationVoiceMode } from '@/lib/ui/settings/chat-settings-options';

import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { SettingsToggleRow } from '../shared/settings-toggle-row';

const MODES: readonly { value: ImpersonationVoiceMode; label: string; description: string }[] = [
  {
    value: 'off',
    label: 'Never',
    description: 'Your line goes straight to the room, exactly as typed. No dialog, no rehearsal.',
  },
  {
    value: 'ask',
    label: 'Ask each time',
    description:
      'The dialog opens with your draft and nothing more — no model is troubled. Send it as written, or ask the character to restate it in their own voice.',
  },
  {
    value: 'always',
    label: 'Always restate',
    description:
      'The dialog opens and the character begins restating your draft at once. You may still send your own words as written.',
  },
];

/**
 * The Composer card: spellcheck, the two typeaheads, and what becomes of a line
 * typed in a character's seat. The port of `ComposerSpellcheckSettings`,
 * `ComposerEmojiSettings`, `ComposerUnicodeSettings` and
 * `ImpersonationVoiceSettings`.
 */
@Component({
  selector: 'qt-composer-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-toggle-row
          heading="Spellcheck in the composer"
          [checked]="settings.composerSpellcheck ?? fallbacks.spellcheck"
          [disabled]="saving()"
          (toggled)="edits.set('composerSpellcheck', $event)"
        >
          Underlines misspelled words in the Salon composer and the Document Mode editor. In the Quilltap desktop app, right-click a flagged word to see suggestions and add it to your dictionary. Source-mode editors (raw Markdown, plain text) stay unsquiggled regardless.
        </qt-settings-toggle-row>
        <qt-settings-toggle-row
          heading="Emoji shortcuts"
          [checked]="settings.composerEmoji ?? fallbacks.emoji"
          [disabled]="saving()"
          (toggled)="edits.set('composerEmoji', $event)"
        >
          Type <code>:</code> and at least two letters to search emoji by name. The toolbar&apos;s emoji button works either way.
        </qt-settings-toggle-row>
        <qt-settings-toggle-row
          heading="Symbol shortcuts"
          [checked]="settings.composerUnicode ?? fallbacks.unicode"
          [disabled]="saving()"
          (toggled)="edits.set('composerUnicode', $event)"
        >
          Type <code>\\</code> and a LaTeX name (<code>\\to</code>, <code>\\phi</code>) or a code point (<code>\\u2192</code>) to insert a symbol. Nothing fires inside a formula, so <code>$$\\phi$$</code> stays as you typed it. The toolbar&apos;s <code>Ω</code> button works either way.
        </qt-settings-toggle-row>
        <fieldset>
          <legend class="qt-settings-section-heading">Impersonated lines in the character&apos;s own words</legend>
          <div class="qt-text-small mt-1">
            When you have taken a character&apos;s seat with the Impersonate button, your draft may be handed first to that character — their own model, their own voice — and returned for your inspection before a syllable reaches the room. Nothing posts until you say so. Speaking as yourself is untouched, as are sends that carry only attachments or tool results.
          </div>
          <div class="mt-3 space-y-2">
            @for (mode of modes; track mode.value) {
              <label class="qt-settings-toggle-row">
                <input
                  type="radio"
                  name="impersonationVoiceMode"
                  class="qt-radio mt-1"
                  [value]="mode.value"
                  [qtChecked]="(settings.impersonationVoiceMode ?? fallbacks.voice) === mode.value"
                  [disabled]="saving()"
                  (qtCheckedChange)="edits.set('impersonationVoiceMode', mode.value)"
                />
                <div class="flex-1">
                  <div class="font-medium">{{ mode.label }}</div>
                  <div class="qt-text-small mt-1">{{ mode.description }}</div>
                </div>
              </label>
            }
          </div>
        </fieldset>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class ComposerCard extends ChatSettingsCard {
  protected readonly modes = MODES;
  protected readonly fallbacks = {
    spellcheck: DEFAULT_COMPOSER_SPELLCHECK,
    emoji: DEFAULT_COMPOSER_EMOJI,
    unicode: DEFAULT_COMPOSER_UNICODE,
    voice: DEFAULT_IMPERSONATION_VOICE_MODE,
  };
}
