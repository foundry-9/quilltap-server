import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { PromptFieldHint } from '@/lib/ui/prompt-fields/field-hints';

import { PromptFieldLabel } from '../../ui/prompt-field-label';

/**
 * A labelled textarea under a prompt-field header: one of the disguise
 * editor's four texts. The port of `TextField` in
 * `components/disguises/disguise-editor.tsx`.
 */
@Component({
  selector: 'qt-disguise-text-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PromptFieldLabel],
  host: { class: 'block' },
  template: `
    <qt-prompt-field-label [hint]="hint()" [fieldId]="fieldId()" optional />
    <!-- Named as its label is, which the accessible-names gate cannot see inside the header. -->
    <textarea
      [id]="fieldId()"
      [attr.aria-label]="hint().label + ' (Optional)'"
      [rows]="rows()"
      class="qt-textarea w-full"
      [value]="value()"
      [disabled]="disabled()"
      (input)="changed.emit($any($event.target).value)"
    ></textarea>`,
})
export class DisguiseTextField {
  readonly fieldId = input.required<string>();
  readonly hint = input.required<PromptFieldHint>();
  readonly value = input.required<string>();
  readonly rows = input(3);
  readonly disabled = input(false);

  readonly changed = output<string>();
}
