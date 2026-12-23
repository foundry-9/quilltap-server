import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import { formatValue } from '@/lib/pascal/expressions';

/** One part of a held roll: its heading and, once it has been changed, what was dealt and a way back to it. */
@Component({
  selector: 'qt-held-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // `title` is an input here, not a native tooltip.
  host: { class: 'block', '[attr.title]': 'null' },
  template: `
    <section class="qt-intervention-section" [class.qt-intervention-section--pinned]="changed()">
      <div class="flex items-baseline justify-between gap-2 mb-1">
        <h3 class="text-sm font-semibold">{{ title() }}</h3>
        @if (changed()) {
          <span class="text-xs qt-text-secondary"
            >{{ dealt() === undefined ? '' : 'dealt: ' + dealt() + ' · ' }}<button type="button" class="qt-intervention-reset" (click)="undone.emit()">reset</button></span
          >
        }
      </div>
      <ng-content />
    </section>
  `,
})
export class HeldSection {
  readonly title = input.required<string>();
  readonly changed = input(false);
  /** The value as first dealt. */
  readonly dealt = input<string>();
  readonly undone = output<void>();
}

/** A number the operator may change. While they type it is theirs; after, the server's. */
@Component({
  selector: 'qt-held-number',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <label class="flex items-center gap-2 text-sm">
      <span class="text-xs qt-text-secondary">{{ label() }}</span>
      <input #field type="number" step="any" class="qt-input w-32" [value]="draft() ?? shown()" (input)="typed(field.value)" (blur)="left(field)" />
    </label>
  `,
})
export class HeldNumber {
  readonly label = input.required<string>();
  readonly value = input.required<number>();
  readonly changed = output<number>();
  protected readonly draft = signal<string | null>(null);
  protected shown(): string {
    return formatValue(this.value());
  }

  protected typed(text: string): void {
    this.draft.set(text);
    const figure = Number(text);
    if (text.trim() !== '' && Number.isFinite(figure)) this.changed.emit(figure);
  }

  protected left(field: HTMLInputElement): void {
    this.draft.set(null);
    field.value = this.shown();
  }
}
