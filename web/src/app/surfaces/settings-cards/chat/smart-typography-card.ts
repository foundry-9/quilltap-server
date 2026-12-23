import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';

import { DEFAULT_SMART_TYPOGRAPHY_SETTINGS } from '@/lib/ui/settings/chat-settings-options';
import { smartTypographyStep } from '@/lib/smart-typography/engine';

import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { rewriteText } from '../shared/rewrite-text';
import { SettingsToggleRow } from '../shared/settings-toggle-row';

/**
 * The Smart Typography card, as the two things it is: quotes curled only on
 * screen, and dashes and an ellipsis written into the text as it is typed. The
 * "Try it" box runs the editor's own engine. The port of
 * `SmartTypographySettings`.
 */
@Component({
  selector: 'qt-smart-typography-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <div class="space-y-4">
          <qt-settings-toggle-row
            heading="Curly quotes when displaying messages"
            [checked]="current().displayQuotes ?? false"
            [disabled]="saving()"
            (toggled)="edits.smartTypography({ displayQuotes: $event })"
          >
            Shows <span class="qt-code-inline">&ldquo;curly quotes&rdquo;</span> in the conversation. What you typed is stored and sent to the model exactly as you typed it — this only changes how it looks, and turning it off puts everything back. Code, math and link addresses are never touched. A roleplay template that claims a quote character as one of its own delimiters keeps its straight quotes.
          </qt-settings-toggle-row>

          <div class="qt-settings-shell qt-settings-field-group">
            <div class="qt-settings-section-heading">Dashes and ellipsis as you type</div>
            <div class="qt-text-small">
              Turns <span class="qt-code-inline">--</span> into an en dash, <span class="qt-code-inline">---</span> into an em dash, and <span class="qt-code-inline">...</span> into an ellipsis while you type in the Salon composer and the Document Mode rich editor. These become real characters in your text. One Backspace or Cmd/Ctrl+Z undoes any of them. Nothing fires inside code blocks, inline code, or source-mode editors, and pasted text is left alone.
            </div>

            <label class="qt-settings-toggle-row">
              <input
                type="checkbox"
                class="qt-checkbox mt-1"
                [qtChecked]="dashes()"
                [disabled]="saving()"
                (qtCheckedChange)="edits.smartTypography({ dashes: $event })"
              />
              <div class="flex-1">
                <div class="qt-text-small font-medium">
                  Dashes (<span class="qt-code-inline">--</span> → <span class="qt-code-inline">–</span>, <span class="qt-code-inline">---</span> → <span class="qt-code-inline">—</span>)
                </div>
              </div>
            </label>

            <label class="qt-settings-toggle-row">
              <input
                type="checkbox"
                class="qt-checkbox mt-1"
                [qtChecked]="ellipsis()"
                [disabled]="saving()"
                (qtCheckedChange)="edits.smartTypography({ ellipsis: $event })"
              />
              <div class="flex-1">
                <div class="qt-text-small font-medium">
                  Ellipsis (<span class="qt-code-inline">...</span> → <span class="qt-code-inline">…</span>)
                </div>
              </div>
            </label>

            <div class="qt-settings-section-heading">Try it</div>
            <div class="qt-text-small qt-text-secondary">
              Type a couple of hyphens or three periods here to watch the substitution happen. This box does not save anything.
              @if (!dashes() && !ellipsis()) {
                (Both toggles are off — substitutions are paused.)
              }
            </div>
            <textarea
              class="qt-input w-full"
              rows="3"
              aria-label="Try smart typography"
              placeholder="Type -- or ... here…"
              [qtValue]="tried()"
              (qtValueChange)="tried.set($event)"
              (keydown)="tryKey($event)"
            ></textarea>
          </div>

          <qt-settings-toggle-row
            heading="Warn about punctuation that looks wrong"
            [checked]="current().punctuationWarnings ?? true"
            [disabled]="saving()"
            (toggled)="edits.smartTypography({ punctuationWarnings: $event })"
          >
            While you type in the Salon composer, marks that will probably confuse the formatting are tinted and underlined: a <span class="qt-code-inline">&quot;</span> opened inside dialogue that is already open (quote someone with single quotes there), a closing quote with nothing to close, a quote stranded between spaces or jammed between words, dialogue that never closes, and an <span class="qt-code-inline">*</span>, <span class="qt-code-inline">((</span> or <span class="qt-code-inline">))</span> with no partner. Hover a mark to see why. Nothing is ever corrected for you, and nothing you are still in the middle of typing is flagged.
          </qt-settings-toggle-row>
        </div>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class SmartTypographyCard extends ChatSettingsCard {
  protected readonly current = computed(() => ({
    ...DEFAULT_SMART_TYPOGRAPHY_SETTINGS,
    ...this.row()?.smartTypographySettings,
  }));
  protected readonly dashes = computed(() => this.current().dashes ?? true);
  protected readonly ellipsis = computed(() => this.current().ellipsis ?? true);
  protected readonly tried = signal('');

  /**
   * One key in the "Try it" box, through the editor's own engine, so the
   * preview cannot disagree about what a keystroke does. This is a plain
   * textarea: the editor's code-block guards have no counterpart here.
   */
  protected tryKey(event: KeyboardEvent): void {
    if (!this.dashes() && !this.ellipsis()) return;
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const box = event.target as HTMLTextAreaElement;
    const { value, selectionStart: start, selectionEnd: end } = box;
    if (start !== end) return;

    const result = smartTypographyStep({
      before: value.slice(Math.max(0, start - 2), start),
      typed: event.key,
      options: { dashes: this.dashes(), ellipsis: this.ellipsis() },
    });
    if (result === null) return;

    event.preventDefault();
    const from = start - result.deleteBefore;
    this.tried.set(rewriteText(box, value.slice(0, from) + result.insert + value.slice(start), from + result.insert.length));
  }
}
