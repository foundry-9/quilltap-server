import { ChangeDetectionStrategy, Component } from '@angular/core';

import { ColourPicker } from './colour-fields';
import { ValueControlBase } from './control';
import { TextControl } from './text-control';

/** A colour picker beside the text field. The picker keeps the alpha of the value it replaces. The port of `ColorControl`. */
@Component({
  selector: 'qt-color-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ColourPicker, TextControl],
  host: { class: 'flex items-start gap-2 min-w-0 flex-1' },
  template: `
    <qt-colour-picker [value]="props().literal" [label]="props().label + ' colour picker'" (picked)="committed.emit($event)" />
    <qt-value-text [props]="props()" (committed)="committed.emit($event)" />
  `,
})
export class ColorControl extends ValueControlBase {}
