import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { EASING_KEYWORDS } from '@/lib/themes/engine/client';
import { isEasing } from '@/lib/themes/editor-model';

import { mintId } from '../dom';
import { CommitText } from './commit-text';

/**
 * A timing function as text, with the easing keywords offered. The port of
 * `EasingField` (`components/theme-editor/controls.tsx`).
 */
@Component({
  selector: 'qt-easing-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommitText],
  host: { class: 'contents' },
  template: `
    <qt-commit-text [value]="value()" [label]="label()" [list]="listId" [problem]="problem" (committed)="committed.emit($event)" />
    <datalist [id]="listId">
      @for (keyword of EASING_KEYWORDS; track keyword) {
        <option [value]="keyword"></option>
      }
    </datalist>
  `,
})
export class EasingField {
  readonly value = input.required<string>();
  readonly label = input.required<string>();
  readonly committed = output<string>();

  protected readonly EASING_KEYWORDS = EASING_KEYWORDS;
  protected readonly listId = mintId('easings');
  protected readonly problem = (text: string): string | null =>
    isEasing(text) ? null : `“${text}” is not a timing function. It will not be applied.`;
}
