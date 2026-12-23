import { ChangeDetectionStrategy, Component } from '@angular/core';

import { ColorControl } from './color-control';
import { ValueControlBase } from './control';
import { FontFamilyControl, FontWeightControl } from './font-controls';
import { LengthControl } from './length-control';
import { ShadowControl } from './shadow-control';
import {
  BlurControl,
  DurationControl,
  EasingControl,
  ImageControl,
  KeywordControl,
  NumberControl,
  OpacityControl,
  ZIndexControl,
} from './simple-controls';
import { TextControl } from './text-control';
import { TransitionControl } from './transition-control';

/**
 * The control for a value's type: its own where it has one, the text control
 * otherwise (raw, border). The port of `ValueControl` and the controls it
 * picks from (`components/theme-editor/controls.tsx`).
 *
 * A row (a token's, or a primitive's) owns everything rows share and takes
 * the control for one mode's value from here. Every typed control is built on
 * the engine's parser for its type (`lib/themes/engine/values/`) and has a
 * text form: it opens in text when the value is one the parser does not
 * understand, and it never rewrites a value it did not parse. Text is checked
 * by the engine's type check, the same message the server gives, and a value
 * that fails it is not applied.
 *
 * Every field has an accessible name built from the row's `label` ("Card,
 * light"), and every number has a field to type in: a slider is never the
 * only way to set one.
 */
@Component({
  selector: 'qt-value-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BlurControl,
    ColorControl,
    DurationControl,
    EasingControl,
    FontFamilyControl,
    FontWeightControl,
    ImageControl,
    KeywordControl,
    LengthControl,
    NumberControl,
    OpacityControl,
    ShadowControl,
    TextControl,
    TransitionControl,
    ZIndexControl,
  ],
  // A block, so a caller that spaces its children spaces this one.
  host: { class: 'block' },
  template: `
    @let value = props();
    @switch (kind()) {
      @case ('color') { <qt-color-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('length') { <qt-length-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('shadow') { <qt-value-shadow [props]="value" (committed)="committed.emit($event)" /> }
      @case ('font-family') { <qt-font-family-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('font-weight') { <qt-font-weight-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('keyword') { <qt-keyword-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('duration') { <qt-duration-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('transition') { <qt-transition-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('opacity') { <qt-opacity-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('blur') { <qt-blur-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('image') { <qt-image-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('z-index') { <qt-z-index-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('number') { <qt-number-control [props]="value" (committed)="committed.emit($event)" /> }
      @case ('easing') { <qt-easing-control [props]="value" (committed)="committed.emit($event)" /> }
      @default { <qt-value-text [props]="value" (committed)="committed.emit($event)" /> }
    }
  `,
})
export class ValueControl extends ValueControlBase {
  /** The control's kind: a radius is a length, a font style a keyword, and a keyword with no words is text. */
  protected kind(): string {
    const { type, options } = this.props();
    if (type === 'radius') return 'length';
    if (type === 'font-style') return 'keyword';
    return type === 'keyword' && !options ? 'text' : type;
  }
}
