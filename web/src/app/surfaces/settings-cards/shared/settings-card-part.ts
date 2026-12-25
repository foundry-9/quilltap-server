import {
  ChangeDetectionStrategy,
  Component,
  ViewContainerRef,
  afterNextRender,
  inject,
  input,
  inputBinding,
  output,
  outputBinding,
  viewChild,
  type Type,
} from '@angular/core';

import { SETTINGS_CARD_PARTS_MAP, type SettingsCardPart as PartName } from '../settings-card-parts';

/** Something a part said: the output's name and what it carried. */
export interface PartEvent {
  name: string;
  value: unknown;
}

/**
 * Draws a piece another folder owns (`SETTINGS_CARD_PARTS`), by its name, with
 * `inputs` bound to it and every output in `outputs` reported by `(said)`. One
 * that cannot be fetched reports `closed`, so its opener forgets it.
 */
@Component({
  selector: 'qt-settings-card-part',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `<ng-container #place />`,
})
export class SettingsCardPart {
  readonly part = input.required<PartName>();
  readonly inputs = input<Readonly<Record<string, unknown>>>({});
  readonly outputs = input<readonly string[]>(['closed']);
  readonly said = output<PartEvent>();

  private readonly parts = inject(SETTINGS_CARD_PARTS_MAP);
  private readonly place = viewChild.required('place', { read: ViewContainerRef });

  constructor() {
    afterNextRender(() => {
      void this.parts[this.part()]().then(
        (component) => this.create(component),
        (error: unknown) => {
          console.error('[Settings] A part of a card failed to load', { part: this.part(), error });
          this.said.emit({ name: 'closed', value: undefined });
        },
      );
    });
  }

  private create(component: Type<unknown>): void {
    const drawn = this.place().createComponent(component, {
      bindings: [
        ...Object.keys(this.inputs()).map((name) => inputBinding(name, () => this.inputs()[name])),
        ...this.outputs().map((name) => outputBinding(name, (value: unknown) => this.said.emit({ name, value }))),
      ],
    });
    // The inputs are set by the first check, not by the making. Left to the next
    // tick, a field would stand on the page before it had the id its label names.
    drawn.changeDetectorRef.detectChanges();
  }
}
