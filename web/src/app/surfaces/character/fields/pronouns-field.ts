import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { PRONOUN_PRESETS, pronounPresetLabel } from '@/lib/ui/character/pronoun-picker';
import type { Pronouns } from '@/lib/ui/character/prose-fields';

import type { ValueBinding } from '../field-bindings';

const PARTS = [
  { part: 'subject', label: 'Subject', placeholder: 'e.g., they' },
  { part: 'object', label: 'Object', placeholder: 'e.g., them' },
  { part: 'possessive', label: 'Possessive', placeholder: 'e.g., their' },
] as const;

/**
 * The pronoun picker: a select over the standard sets, *Not set*, and *Custom*,
 * which opens three free fields. A preset commits at once; a custom part
 * commits as it is left.
 *
 * @example
 * <qt-pronouns-field fieldId="facts-pronouns" [pronouns]="pronouns" description="How they are spoken of." />
 */
@Component({
  selector: 'qt-pronouns-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <label [attr.for]="fieldId()" class="qt-label mb-1">Pronouns</label>
    <p class="qt-text-xs mb-2">{{ description() }}</p>
    <select #choice [id]="fieldId()" class="qt-select" [disabled]="disabled()" (change)="choose(choice.value)">
      @for (preset of presets; track preset.label) {
        <option [value]="preset.label" [selected]="preset.label === current()">{{ preset.label }}</option>
      }
    </select>
    @if (isCustom() && pronouns().value(); as value) {
      <div class="mt-2 grid grid-cols-3 gap-2">
        @for (one of parts; track one.part) {
          <div>
            <label [attr.for]="fieldId() + '-' + one.part" class="block qt-text-xs mb-1">{{ one.label }}</label>
            <input
              #field
              [id]="fieldId() + '-' + one.part"
              type="text"
              class="qt-input"
              [class.qt-border-destructive]="pronouns().error?.()"
              [attr.aria-invalid]="pronouns().error?.() ? true : null"
              [attr.aria-describedby]="pronouns().error?.() ? fieldId() + '-error' : null"
              [placeholder]="one.placeholder"
              [value]="value[one.part]"
              [disabled]="disabled()"
              (input)="edit(value, one.part, field.value)"
              (blur)="pronouns().commit?.()"
              (keydown.enter)="$event.preventDefault(); pronouns().commit?.()"
            />
          </div>
        }
      </div>
    }
    @if (pronouns().error?.(); as reason) {
      <p [id]="fieldId() + '-error'" class="mt-1 qt-text-small qt-text-destructive" role="alert">{{ reason }}</p>
    }
  `,
})
export class PronounsField {
  /** The select's id; the custom parts add `-subject` and so on. */
  readonly fieldId = input.required<string>();
  readonly pronouns = input.required<ValueBinding<Pronouns | null>>();
  /** The line under the label. */
  readonly description = input.required<string>();
  readonly disabled = input(false);

  protected readonly presets = PRONOUN_PRESETS;
  protected readonly parts = PARTS;
  /**
   * Set when *Custom* is picked over a preset, whose parts then seed the free
   * fields; a value no preset matches is custom on its own.
   */
  private readonly customOpen = signal(false);
  protected readonly isCustom = computed(() => {
    const value = this.pronouns().value();
    return this.customOpen() || (value !== null && pronounPresetLabel(value) === 'Custom');
  });
  protected readonly current = computed(() => (this.isCustom() ? 'Custom' : pronounPresetLabel(this.pronouns().value())));

  protected choose(label: string): void {
    const preset = PRONOUN_PRESETS.find((one) => one.label === label);
    if (!preset) return;
    const pronouns = this.pronouns();
    this.customOpen.set(preset.value === 'custom');
    if (preset.value === 'custom') {
      // Custom parts are committed as each one is left.
      const value = pronouns.value();
      pronouns.change(value ? { ...value } : { subject: '', object: '', possessive: '' });
      return;
    }
    pronouns.change(preset.value === null ? null : { ...preset.value });
    pronouns.commit?.();
  }

  protected edit(value: Pronouns, part: keyof Pronouns, text: string): void {
    this.pronouns().change({ ...value, [part]: text });
  }
}
