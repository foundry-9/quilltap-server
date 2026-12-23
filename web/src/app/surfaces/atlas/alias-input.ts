import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import { addAliasTerms } from '@/lib/atlas/alias-terms';
import { ATLAS_MAX_ALIASES } from '@/lib/schemas/atlas.types';

/**
 * The alias field, a token input. Typing a word and pressing Enter or a comma
 * adds it as an alias; Backspace in an empty field takes the last one off;
 * each alias carries its own remove button. Pasting `lander, car` adds both.
 * A word already present (any case) is not added twice, and neither is the
 * entry's own name. Leaving the field adds what was typed, so nothing is lost
 * to a click on Save. The port of `AtlasAliasInput`
 * (`components/atlas/atlas-alias-input.tsx`).
 *
 * The disguise editor (L16) uses it too, with its own hint, placeholder and
 * limit.
 */
@Component({
  selector: 'qt-atlas-alias-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="space-y-1">
      <label class="text-sm qt-text" [attr.for]="fieldId()">{{ label() }}</label>
      <p [id]="fieldId() + '-hint'" class="qt-text-xs qt-text-secondary">
        @if (hint()) {
          {{ hint() }}
        } @else {
          Other words it answers to — &ldquo;lander&rdquo;, &ldquo;the car&rdquo;. Press Enter or a comma after each; Backspace in an
          empty field takes the last one off. Plurals are yours to add.
        }
      </p>
      <div class="flex flex-wrap items-center gap-1 rounded border qt-border-default px-2 py-1">
        @if (aliases().length > 0) {
          <ul class="flex flex-wrap items-center gap-1" [attr.aria-label]="label() + ': ' + aliases().length">
            @for (alias of aliases(); track alias) {
              <li class="qt-badge qt-badge-secondary inline-flex items-center gap-1">
                <span>{{ alias }}</span>
                <button
                  type="button"
                  class="qt-button-ghost qt-button-sm leading-none px-1"
                  [attr.aria-label]="'Remove alias ' + alias"
                  [attr.title]="'Remove alias ' + alias"
                  [disabled]="disabled()"
                  (click)="removeAt($index)"
                >×</button>
              </li>
            }
          </ul>
        }
        <input
          [id]="fieldId()"
          type="text"
          class="qt-input qt-input-sm flex-1 min-w-[8rem] border-0"
          [value]="text()"
          [disabled]="disabled()"
          [attr.aria-describedby]="fieldId() + '-hint'"
          [placeholder]="aliases().length === 0 ? placeholder() : ''"
          (input)="text.set($any($event.target).value)"
          (keydown)="onKeydown($event)"
          (paste)="onPaste($event)"
          (blur)="commit(text())"
        />
      </div>
    </div>
  `,
})
export class AtlasAliasInput {
  /** The `id` of the text field (the visible label points at it). */
  readonly fieldId = input.required<string>();
  readonly label = input.required<string>();
  readonly aliases = input.required<readonly string[]>();
  /** The entry's canonical name; an alias equal to it is never added. */
  readonly name = input('');
  readonly disabled = input(false);
  /** The helper line under the label; the Atlas's when omitted. */
  readonly hint = input<string>();
  /** The empty field's placeholder; the Atlas's when omitted. */
  readonly placeholder = input('lander, car, dinghy');
  /** The most aliases the field takes; the Atlas's limit when omitted. */
  readonly max = input(ATLAS_MAX_ALIASES);

  readonly changed = output<string[]>();

  protected readonly text = signal('');

  protected commit(value: string): void {
    if (value.trim()) {
      const next = addAliasTerms(this.aliases(), value, this.name(), this.max());
      if (next.length !== this.aliases().length) this.changed.emit(next);
    }
    this.text.set('');
  }

  protected removeAt(index: number): void {
    this.changed.emit(this.aliases().filter((_, i) => i !== index));
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      this.commit(this.text());
    } else if (event.key === 'Backspace' && this.text() === '' && this.aliases().length > 0) {
      event.preventDefault();
      this.removeAt(this.aliases().length - 1);
    }
  }

  protected onPaste(event: ClipboardEvent): void {
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (!pasted.includes(',')) return;
    event.preventDefault();
    this.commit(`${this.text()}${pasted}`);
  }
}
