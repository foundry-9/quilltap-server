import {
  ChangeDetectionStrategy,
  Component,
  ViewContainerRef,
  afterNextRender,
  booleanAttribute,
  computed,
  inject,
  input,
  inputBinding,
  output,
  outputBinding,
  signal,
  viewChild,
  type Type,
} from '@angular/core';

import { NotPortedNotice, notPortedSentence } from '../../../workspace/doors';
import { SETTINGS_CARD_PARTS_MAP, type SettingsCardPart as PartName } from '../settings-card-parts';

/** Something a part said: the output's name and what it carried. */
export interface PartEvent {
  name: string;
  value: unknown;
}

/**
 * Draws a piece another lane owns (`SETTINGS_CARD_PARTS`), by its name, with
 * `inputs` bound to it and every output in `outputs` reported by `(said)`.
 *
 * A `dialog` part nobody has ported says so as a toast and reports `closed` at
 * once, so its opener forgets it; any other says so in its place.
 */
@Component({
  selector: 'qt-settings-card-part',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <ng-container #place />
    @if (missing() && !dialog()) {
      <p class="qt-text-small qt-text-secondary">{{ notice() }}</p>
    }
  `,
})
export class SettingsCardPart {
  readonly part = input.required<PartName>();
  /** What the piece is called, as the subject of a sentence: "The log viewer". */
  readonly what = input.required<string>();
  readonly inputs = input<Readonly<Record<string, unknown>>>({});
  readonly outputs = input<readonly string[]>(['closed']);
  readonly dialog = input(false, { transform: booleanAttribute });
  readonly said = output<PartEvent>();

  private readonly parts = inject(SETTINGS_CARD_PARTS_MAP);
  private readonly notPorted = inject(NotPortedNotice);
  private readonly place = viewChild.required('place', { read: ViewContainerRef });
  protected readonly missing = signal(false);
  protected readonly notice = computed(() => notPortedSentence(this.what()));

  constructor() {
    afterNextRender(() => {
      const load = this.parts[this.part()];
      if (load) {
        void load().then(
          (component) => this.create(component),
          (error: unknown) => {
            console.error('[Settings] A part of a card failed to load', { part: this.part(), error });
            this.said.emit({ name: 'closed', value: undefined });
          },
        );
        return;
      }
      this.missing.set(true);
      if (this.dialog()) {
        this.notPorted.say(this.what());
        this.said.emit({ name: 'closed', value: undefined });
      }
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
