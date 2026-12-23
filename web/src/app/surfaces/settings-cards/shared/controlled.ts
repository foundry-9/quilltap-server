import { Directive, ElementRef, type OnDestroy, afterEveryRender, afterRenderEffect, booleanAttribute, inject, input, output, signal } from '@angular/core';

/**
 * Fields that show what is stored, not what was last pressed: React's
 * controlled inputs, for the settings cards.
 *
 * A setting is saved the moment its control changes, and a save the server
 * refuses is rolled back. The browser moves the control without Angular's
 * knowing, so a plain `[checked]="on()"` whose value ends where it began
 * leaves the box ticked over a setting that is off. These write the element
 * after every render instead, whenever it differs from the value given.
 */

/** A checkbox or a radio button: `<input type="checkbox" [qtChecked]="on()" (qtCheckedChange)="save($event)" />`. */
@Directive({
  selector: 'input[qtChecked]',
  host: { '(change)': 'qtCheckedChange.emit(element.checked)' },
})
export class CheckedInput {
  readonly qtChecked = input.required<boolean>();
  /** What the control was just set to. */
  readonly qtCheckedChange = output<boolean>();

  protected readonly element = inject<ElementRef<HTMLInputElement>>(ElementRef).nativeElement;

  constructor() {
    afterEveryRender({
      write: () => {
        if (this.element.checked !== this.qtChecked()) this.element.checked = this.qtChecked();
      },
    });
  }
}

/**
 * A text field, a number field, a textarea or a select:
 * `<input type="text" [qtValue]="draft()" (qtValueChange)="draft.set($event)" />`.
 * A select whose value is none of its options shows its first, as React's does.
 */
@Directive({
  selector: 'input[qtValue], textarea[qtValue], select[qtValue]',
  host: { '(input)': 'typed()', '(change)': 'chosen()' },
})
export class ValueInput {
  readonly qtValue = input.required<string | number>();
  /** What was just typed (each keystroke) or chosen. */
  readonly qtValueChange = output<string>();

  protected readonly element = inject<ElementRef<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>>(ElementRef)
    .nativeElement;

  constructor() {
    afterEveryRender({ write: () => this.sync() });
  }

  protected typed(): void {
    if (!(this.element instanceof HTMLSelectElement)) this.qtValueChange.emit(this.element.value);
  }

  protected chosen(): void {
    if (this.element instanceof HTMLSelectElement) this.qtValueChange.emit(this.element.value);
  }

  private sync(): void {
    const element = this.element;
    const wanted = String(this.qtValue());
    if (element.value === wanted) return;
    if (!(element instanceof HTMLSelectElement)) {
      element.value = wanted;
      return;
    }
    const options = [...element.options];
    const index = options.findIndex((option) => option.value === wanted);
    element.selectedIndex = index >= 0 ? index : options.findIndex((option) => !option.disabled);
  }
}

/**
 * A text field saved when it is left, and on Enter too with `enterCommits`:
 * `<input type="text" [disabled]="saving()" [qtValue]="draft()" (qtValueChange)="draft.set($event)" (qtCommit)="save()" />`.
 *
 * A card disables its fields while a save is under way. The browser takes the
 * focus from a field that is disabled, and with it whatever is being typed: a
 * person who tabs from one field to the next would lose their next entry to
 * the save of the last. So the field with the focus stays open. If it is
 * finished before the save is, its `qtCommit` waits for that save, and so is
 * worked out from what the save left behind and never overlaps it.
 */
@Directive({
  selector: 'input[qtCommit], textarea[qtCommit]',
  host: {
    '[disabled]': 'disabled() && !focused()',
    '(focus)': 'focused.set(true); finished.set(false)',
    '(input)': 'finished.set(false)',
    '(blur)': 'focused.set(false); finished.set(true)',
    '(keydown.enter)': 'entered($event)',
  },
})
export class CommitInput implements OnDestroy {
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Enter commits as well, and leaves the focus where it is. */
  readonly enterCommits = input(false, { transform: booleanAttribute });
  /** The entry is finished, and no save is under way. */
  readonly qtCommit = output<void>();

  protected readonly focused = signal(false);
  /** Finished, and not yet committed. */
  protected readonly finished = signal(false);

  constructor() {
    // After the render, when `disabled` is what the card now says it is.
    afterRenderEffect(() => {
      if (this.finished() && !this.disabled()) this.commit();
    });
  }

  /** The card closed with an entry still waiting: it is not to be lost. */
  ngOnDestroy(): void {
    if (this.finished()) this.commit();
  }

  protected entered(event: Event): void {
    if (!this.enterCommits()) return;
    event.preventDefault();
    this.finished.set(true);
  }

  private commit(): void {
    this.finished.set(false);
    this.qtCommit.emit();
  }
}

/** All of them, for a card's `imports`. */
export const CONTROLLED = [CheckedInput, ValueInput, CommitInput] as const;
