import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { PromptFieldHint } from '@/lib/ui/prompt-fields/field-hints';

/**
 * The header of a prompt-bearing field: the label line, the helper paragraph
 * and a worked example in the field's correct form of address. The port of
 * `PromptFieldLabel` (`components/prompt-fields/PromptFieldLabel.tsx`).
 *
 * It draws the header only and goes above any input. The words come from
 * `PROMPT_FIELD_HINTS` (`lib/ui/prompt-fields/field-hints.ts`), shared with
 * React; pass a `hint`, or override single pieces. Controls for the label
 * row's right end are the content.
 *
 * @example
 * <qt-prompt-field-label [hint]="hints.wardrobeInstructions" optional />
 */
@Component({
  selector: 'qt-prompt-field-label',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block mb-2' },
  template: `
    <div class="flex items-center justify-between">
      @if (note()) {
        <p class="qt-label qt-text">{{ line() }}@if (required()) {<span class="qt-text-destructive"> *</span>}</p>
      } @else {
        <label [attr.for]="fieldId() ?? null" class="block qt-label qt-text">{{ line() }}@if (required()) {<span class="qt-text-destructive"> *</span>}</label>
      }
      <ng-content />
    </div>
    @if (helperText(); as text) {
      <p class="text-xs qt-text-secondary mt-1">{{ text }}</p>
    }
    @if (exampleText(); as text) {
      <p class="text-xs qt-text-secondary mt-1">Written as: <em>{{ text }}</em></p>
    }
  `,
})
export class PromptFieldLabel {
  /** Hint bundle from `PROMPT_FIELD_HINTS`; the single inputs override it. */
  readonly hint = input<PromptFieldHint>();
  readonly label = input<string>();
  /** Adds " (Optional)" after the label. */
  readonly optional = input(false, { transform: (value: boolean | '') => value !== false });
  /** Adds a destructive " *" after the label. */
  readonly required = input(false, { transform: (value: boolean | '') => value !== false });
  /** `id` of the field this labels. */
  readonly fieldId = input<string>();
  readonly helper = input<string>();
  readonly example = input<string>();
  /** A note for a group of fields, not the label of one: the label line is a paragraph (#650). */
  readonly note = input(false, { transform: (value: boolean | '') => value !== false });

  protected readonly line = computed(
    () => `${this.label() ?? this.hint()?.label ?? ''}${this.optional() ? ' (Optional)' : ''}`,
  );
  protected readonly helperText = computed(() => this.helper() ?? this.hint()?.helper);
  protected readonly exampleText = computed(() => this.example() ?? this.hint()?.example);
}
