import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { valueOf } from '../dom';
import { SelectValue } from '../select-value';

/** A select of plain words. The port of `WordSelect` (`components/theme-editor/controls.tsx`). */
@Component({
  selector: 'qt-word-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SelectValue],
  host: { class: 'contents' },
  template: `
    <select class="qt-select qt-text-xs" [qtSelectValue]="value()" [attr.aria-label]="label()" (change)="changed.emit(valueOf($event))">
      @for (word of words(); track word) {
        <option [value]="word">{{ describe()?.(word) ?? word }}</option>
      }
    </select>
  `,
})
export class WordSelect {
  readonly value = input.required<string>();
  readonly label = input.required<string>();
  readonly words = input.required<readonly string[]>();
  /** What an option says, when it is not the word itself. */
  readonly describe = input<(word: string) => string>();

  readonly changed = output<string>();

  protected readonly valueOf = valueOf;
}
