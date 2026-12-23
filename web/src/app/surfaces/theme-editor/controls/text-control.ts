import { ChangeDetectionStrategy, Component } from '@angular/core';

import { ValueControlBase, refusal } from './control';
import { CommitText } from './commit-text';

/**
 * The value as text, checked by the engine's type check. The port of
 * `TextControl` (`components/theme-editor/controls.tsx`).
 */
@Component({
  selector: 'qt-value-text',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommitText],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-commit-text
      [value]="props().value"
      [label]="props().label + ' value'"
      [placeholder]="props().placeholder"
      [problem]="problem"
      (committed)="committed.emit($event)"
    />
  `,
})
export class TextControl extends ValueControlBase {
  protected readonly problem = (text: string): string | null => refusal(this.props().type, text, this.props().options);
}
