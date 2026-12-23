import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { type TextReplacementRule } from '@/lib/schemas/text-replacement.types';
import { DEFAULT_TEXT_REPLACEMENTS_ENABLED } from '@/lib/ui/settings/chat-settings-options';
import { TEXT_REPLACEMENT_TRIGGER_CHARS, isTextReplacementBoundary } from '@/lib/text-replacement/boundary';
import { findReplacement } from '@/lib/text-replacement/rules';

import { TEXT_REPLACEMENT_RULES_URL, injectTextReplacementRules } from '../../../data/text-replacement-rules';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { rewriteText } from '../shared/rewrite-text';
import { SettingsToggleRow } from '../shared/settings-toggle-row';
import { TextReplacementRuleRow } from './text-replacement-rule-row';
import { QueryClient, injectMutation } from '@tanstack/angular-query';

interface NewRule {
  fromText: string;
  toText: string;
  caseSensitive: boolean;
}

const EMPTY_FORM: NewRule = { fromText: '', toText: '', caseSensitive: false };

/** The server's sentence, else what could not be done and the HTTP status. */
function ruleErrorMessage(error: unknown, verb: 'add' | 'update' | 'delete'): string {
  return apiErrorMessage(
    error,
    error instanceof ApiFetchError ? `Failed to ${verb} rule (HTTP ${error.status})` : `Failed to ${verb} rule.`,
  );
}

function sendRule(url: string, method: 'POST' | 'PATCH', body: Partial<TextReplacementRule>) {
  return apiFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

/**
 * The Text Replacement card: the switch, the rules, and a box to try them in,
 * which fires exactly when the editors' plugin would. The port of
 * `TextReplacementSettings`.
 */
@Component({
  selector: 'qt-replacement-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsToggleRow, TextReplacementRuleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <div class="space-y-4">
          <qt-settings-toggle-row
            heading="Text replacement (autocorrect)"
            [checked]="enabled()"
            [disabled]="saving()"
            (toggled)="edits.set('textReplacementsEnabled', $event)"
          >
            Replaces literal triggers with replacement text on word boundaries (space, tab, and the usual terminal punctuation) as you type in the Salon composer and the Document Mode rich editor. Pure literal matching — no snippets, no regex. One Cmd/Ctrl+Z reverts a replacement. Source-mode editors (raw Markdown, plain text) are unaffected.
          </qt-settings-toggle-row>

          <form class="qt-settings-shell space-y-3" aria-label="Add a text-replacement rule" (submit)="add($event)">
            <div class="qt-settings-section-heading">Add a rule</div>
            <div class="grid grid-cols-1 sm:grid-cols-[1fr,1fr,auto] gap-2 items-end">
              <label class="flex flex-col gap-1">
                <span class="qt-text-small qt-text-secondary">Trigger</span>
                <input
                  type="text"
                  class="qt-input"
                  maxlength="100"
                  placeholder="e.g. teh"
                  [disabled]="busy()"
                  [qtValue]="form().fromText"
                  (qtValueChange)="edit({ fromText: $event })"
                />
              </label>
              <label class="flex flex-col gap-1">
                <span class="qt-text-small qt-text-secondary">Replacement</span>
                <input
                  type="text"
                  class="qt-input"
                  maxlength="1000"
                  placeholder="e.g. the"
                  [disabled]="busy()"
                  [qtValue]="form().toText"
                  (qtValueChange)="edit({ toText: $event })"
                />
              </label>
              <button
                type="submit"
                class="qt-button-primary self-end"
                [disabled]="busy() || !form().fromText.trim() || !form().toText"
              >
                Add
              </button>
            </div>
            <label class="flex items-center gap-2 qt-text-small">
              <input
                type="checkbox"
                class="qt-checkbox"
                [qtChecked]="form().caseSensitive"
                [disabled]="busy()"
                (qtCheckedChange)="edit({ caseSensitive: $event })"
              />
              <span>Case-sensitive</span>
            </label>
            @if (addError(); as message) {
              <div class="qt-text-small qt-text-destructive">{{ message }}</div>
            }
          </form>

          <div class="qt-settings-shell p-0">
            <div class="p-4 border-b qt-border-default">
              <div class="qt-settings-section-heading">Rules</div>
              <div class="qt-text-small qt-text-secondary">{{ tally() }}</div>
              @if (ruleError(); as message) {
                <div role="alert" class="qt-text-small qt-text-destructive mt-2">{{ message }}</div>
              }
            </div>
            @if (rules().length > 0) {
              <ul>
                @for (rule of rules(); track rule.id) {
                  <li
                    class="grid grid-cols-1 sm:grid-cols-[1fr,1fr,auto,auto,auto] gap-2 items-center p-3 border-t qt-border-default first:border-t-0"
                  >
                    <qt-replacement-rule-row
                      [rule]="rule"
                      [disabled]="busy()"
                      (patched)="patcher.mutate({ id: rule.id, patch: $event })"
                      (deleted)="deleter.mutate(rule.id)"
                    />
                  </li>
                }
              </ul>
            } @else if (!list.isLoading()) {
              <div class="p-4 qt-text-small qt-text-secondary italic">No rules yet — add one above.</div>
            }
          </div>

          <div class="qt-settings-shell qt-settings-field-group">
            <div class="qt-settings-section-heading">Try it</div>
            <div class="qt-text-small qt-text-secondary">
              Type here and add a trigger character (space, period, etc.) to see your rules fire. This box does not save anything.
              @if (!enabled()) {
                (Master toggle is off — replacements are paused.)
              }
            </div>
            <textarea
              class="qt-input w-full"
              rows="3"
              aria-label="Try text replacement"
              placeholder="Type a trigger word, then press space…"
              [qtValue]="tried()"
              (qtValueChange)="tried.set($event)"
              (keydown)="tryKey($event)"
            ></textarea>
          </div>
        </div>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class TextReplacementCard extends ChatSettingsCard {
  private readonly queryClient = inject(QueryClient);

  protected readonly enabled = computed(() => this.row()?.textReplacementsEnabled ?? DEFAULT_TEXT_REPLACEMENTS_ENABLED);
  protected readonly list = injectTextReplacementRules();
  protected readonly rules = computed(() => this.list.rules() ?? []);
  protected readonly tally = computed(() => {
    if (this.list.isLoading()) return 'Loading…';
    const count = this.rules().length;
    return `${count} rule${count === 1 ? '' : 's'} defined.`;
  });

  protected readonly form = signal(EMPTY_FORM);
  protected readonly addError = signal<string | null>(null);
  /** A refused edit or delete, said on screen (#296). */
  protected readonly ruleError = signal<string | null>(null);
  protected readonly tried = signal('');

  private readonly adder = injectMutation(() => ({
    mutationFn: (rule: NewRule) => sendRule(TEXT_REPLACEMENT_RULES_URL, 'POST', rule),
    onSuccess: () => {
      this.form.set(EMPTY_FORM);
      return this.refresh();
    },
  }));
  protected readonly patcher = injectMutation(() => ({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<TextReplacementRule> }) =>
      sendRule(`${TEXT_REPLACEMENT_RULES_URL}/${id}`, 'PATCH', patch),
    onMutate: () => this.ruleError.set(null),
    onError: (error: Error) => this.reportRule(error, 'update'),
    // After a refusal too: the list goes back to what the server has.
    onSettled: () => this.refresh(),
  }));
  protected readonly deleter = injectMutation(() => ({
    mutationFn: (id: string) => apiFetch(`${TEXT_REPLACEMENT_RULES_URL}/${id}`, { method: 'DELETE' }),
    onMutate: () => this.ruleError.set(null),
    onError: (error: Error) => this.reportRule(error, 'delete'),
    onSuccess: () => this.refresh(),
  }));
  protected readonly busy = computed(
    () => this.adder.isPending() || this.patcher.isPending() || this.deleter.isPending(),
  );

  protected edit(change: Partial<NewRule>): void {
    this.form.update((form) => ({ ...form, ...change }));
  }

  protected async add(event: Event): Promise<void> {
    event.preventDefault();
    this.addError.set(null);
    const { fromText, toText, caseSensitive } = this.form();
    if (!fromText.trim() || !toText) {
      this.addError.set('Both trigger and replacement are required.');
      return;
    }
    try {
      await this.adder.mutateAsync({ fromText: fromText.trim(), toText, caseSensitive });
    } catch (error) {
      this.addError.set(ruleErrorMessage(error, 'add'));
    }
  }

  /** One key in the "Try it" box, under the plugin's own conditions, so the preview is what the composer does. */
  protected tryKey(event: KeyboardEvent): void {
    const compiled = this.list.compiled();
    if (!this.enabled() || compiled.empty || event.isComposing) return;
    if (!TEXT_REPLACEMENT_TRIGGER_CHARS.has(event.key)) return;
    const box = event.target as HTMLTextAreaElement;
    const { value, selectionStart: start, selectionEnd: end } = box;
    if (start !== end) return;

    // Only at the end of a word: what follows is nothing, or another boundary.
    const following = value[start];
    if (following !== undefined && !isTextReplacementBoundary(following)) return;
    let wordStart = start;
    while (wordStart > 0 && !isTextReplacementBoundary(value[wordStart - 1]!)) wordStart--;
    if (wordStart === start) return;
    const replacement = findReplacement(value.slice(wordStart, start), compiled);
    if (replacement === undefined) return;

    event.preventDefault();
    const written = replacement + event.key;
    this.tried.set(rewriteText(box, value.slice(0, wordStart) + written + value.slice(start), wordStart + written.length));
  }

  private reportRule(error: Error, verb: 'update' | 'delete'): void {
    const message = ruleErrorMessage(error, verb);
    console.error('[TextReplacementCard] A rule was not saved', { verb, error: message });
    this.ruleError.set(message);
  }

  private refresh(): Promise<void> {
    return this.queryClient.invalidateQueries({ queryKey: queryKeys.settings.textReplacements });
  }
}
