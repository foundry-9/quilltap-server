import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { isAcceptedColour, pickedValue, pickerHex } from '@/lib/themes/editor-model';

import { valueOf } from '../dom';
import { CommitText } from './commit-text';

/** Why `text` is not a colour inside a larger value, which may also be a `var()` or a keyword; null when it is one. */
function inlineColourProblem(text: string): string | null {
  const accepted =
    isAcceptedColour(text) || /^var\(--[\w-]+(\s*,[^)]*)?\)$/.test(text) || /^(currentcolor|transparent)$/i.test(text);
  return accepted ? null : 'Not a colour the atelier recognises; it will not be applied.';
}

/**
 * The colour picker beside a colour's text. What it picks keeps the alpha of
 * `value`, the colour it replaces. The port of `ColourPicker`
 * (`components/theme-editor/controls.tsx`).
 */
@Component({
  selector: 'qt-colour-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <input
      type="color"
      class="w-8 h-8 p-0 border qt-border-default rounded cursor-pointer flex-shrink-0"
      [value]="hex()"
      [attr.aria-label]="label()"
      (input)="pick(valueOf($event))"
    />
  `,
})
export class ColourPicker {
  readonly value = input.required<string | null>();
  readonly label = input.required<string>();
  readonly picked = output<string>();

  protected readonly valueOf = valueOf;
  protected readonly hex = computed(() => pickerHex(this.value()) ?? '#000000');

  protected pick(hex: string): void {
    this.picked.emit(pickedValue(hex, this.value()));
  }
}

/** A colour inside a larger value (a shadow layer's): a picker and the text. The port of `InlineColour`. */
@Component({
  selector: 'qt-inline-colour',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ColourPicker, CommitText],
  host: { class: 'flex items-start gap-1 min-w-0 flex-1' },
  template: `
    <qt-colour-picker [value]="value()" [label]="label() + ' picker'" (picked)="changed.emit($event)" />
    <qt-commit-text [value]="value()" [label]="label()" [problem]="problem" (committed)="changed.emit($event)" />
  `,
})
export class InlineColour {
  readonly value = input.required<string>();
  readonly label = input.required<string>();
  readonly changed = output<string>();

  protected readonly problem = inlineColourProblem;
}
