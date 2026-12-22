import { ChangeDetectionStrategy, Component, ElementRef, booleanAttribute, computed, input, output, viewChildren } from '@angular/core';

export interface SegmentedOption<V extends string> {
  value: V;
  label: string;
  title?: string;
  disabled?: boolean;
}

type MoveTarget = 'next' | 'previous' | 'first' | 'last';

const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown']);
const PREVIOUS_KEYS = new Set(['ArrowLeft', 'ArrowUp']);

/**
 * A row of buttons of which exactly one is chosen, drawn as the caller likes
 * and behaving as the WAI-ARIA radio group pattern asks: one tab stop (the
 * chosen option, or the first that can be chosen), and the arrow keys, Home
 * and End move to another option and choose it. Clicking an option chooses
 * it. The port of `SegmentedRadioGroup`
 * (`components/ui/SegmentedRadioGroup.tsx`).
 *
 * The host element is the group itself, so the classes that lay the options
 * out go on it directly (React's `className`). `segmentedButtonClass`
 * (`@/lib/ui/segmented`) gives
 * the usual look of an option.
 *
 * @example
 * <qt-segmented-radio-group
 *   class="flex rounded overflow-hidden border qt-border-default"
 *   ariaLabel="Roll kind"
 *   [options]="kinds"
 *   [value]="kind()"
 *   [optionClass]="optionClass"
 *   (selected)="kind.set($event)"
 * />
 */
@Component({
  selector: 'qt-segmented-radio-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'radiogroup', '[attr.aria-label]': 'ariaLabel()' },
  template: `
    @for (option of options(); track option.value; let index = $index) {
      <button
        #button
        type="button"
        role="radio"
        [attr.aria-checked]="index === chosen()"
        [attr.tabindex]="index === tabStop() ? 0 : -1"
        [class]="optionClass()(option.value, index === chosen())"
        [disabled]="disabled() || !!option.disabled"
        [attr.title]="option.title ?? null"
        (click)="selected.emit(option.value)"
        (keydown)="onKeydown(index, $event)"
      >{{ option.label }}</button>
    }
  `,
})
export class SegmentedRadioGroup<V extends string> {
  readonly options = input.required<readonly SegmentedOption<V>[]>();
  /** The chosen option's value; null when none is. */
  readonly value = input.required<V | null>();
  readonly ariaLabel = input.required<string>();
  /** Disables every option. */
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Classes on one option, by whether it is the chosen one. */
  readonly optionClass = input.required<(value: V, selected: boolean) => string>();
  /** An option was clicked or reached with the keyboard. */
  readonly selected = output<V>();

  private readonly buttons = viewChildren<ElementRef<HTMLButtonElement>>('button');

  protected readonly chosen = computed(() => this.options().findIndex((option) => option.value === this.value()));

  /** The one option Tab lands on: the chosen one, or the first that can be chosen. */
  protected readonly tabStop = computed(() => {
    const chosen = this.chosen();
    return chosen >= 0 && this.enabled(chosen) ? chosen : this.options().findIndex((_, i) => this.enabled(i));
  });

  private enabled(index: number): boolean {
    return !this.disabled() && !this.options()[index]?.disabled;
  }

  /** Focus and choose the nearest option that can be chosen in the direction asked, wrapping round. */
  private move(from: number, target: MoveTarget): void {
    const options = this.options();
    const count = options.length;
    const order =
      target === 'first' || target === 'last'
        ? Array.from({ length: count }, (_, k) => (target === 'first' ? k : count - 1 - k))
        : Array.from({ length: count - 1 }, (_, k) => (target === 'next' ? from + 1 + k : from - 1 - k + count) % count);
    const to = order.find((i) => this.enabled(i));
    if (to === undefined || to === from) return;
    this.buttons()[to]?.nativeElement.focus();
    this.selected.emit(options[to].value);
  }

  protected onKeydown(index: number, event: KeyboardEvent): void {
    let target: MoveTarget | null = null;
    if (NEXT_KEYS.has(event.key)) target = 'next';
    else if (PREVIOUS_KEYS.has(event.key)) target = 'previous';
    else if (event.key === 'Home') target = 'first';
    else if (event.key === 'End') target = 'last';
    if (!target) return;
    event.preventDefault();
    this.move(index, target);
  }
}
