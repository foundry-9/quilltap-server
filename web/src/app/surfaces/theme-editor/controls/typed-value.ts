import { ChangeDetectionStrategy, Component, computed, input, signal, type Signal } from '@angular/core';

import { isVarReference } from '@/lib/themes/engine/client';

import type { ValueControlBase } from './control';
import { TextControl } from './text-control';

/** A control's value as the structure its parser reads, and the way back to text. */
export interface TypedValue<T> {
  /** The structure for the controls to draw, or null while the value is shown as text. */
  readonly shown: Signal<{ readonly value: T } | null>;
  /** The value is one the parser does not understand. */
  readonly beyond: Signal<boolean>;
  /** Show the value as text, or go back to the controls. */
  toggle(): void;
  /** Format `next` and commit it, when that differs from the value. */
  set(next: T): void;
}

/**
 * The state of a typed control: the structure behind its value, and whether
 * it is shown as text. A typed control never rewrites a value it did not
 * parse: it commits only when the person changes something in it.
 *
 * The controls start from the value in force, the placeholder when the token
 * is unset, or the literal when the value only follows another (so changing
 * one gives it a value of its own).
 */
export function typedValue<T>(control: ValueControlBase, parse: (value: string) => T | null, format: (structure: T) => string): TypedValue<T> {
  const source = computed(() => {
    const { value, literal, placeholder } = control.props();
    if (value.trim() === '') return placeholder ?? '';
    return isVarReference(value.trim()) && literal !== null && literal.trim() !== '' ? literal : value;
  });
  const parsed = computed(() => (source().trim() === '' ? null : parse(source())));
  const chosenText = signal(false);
  return {
    shown: computed(() => {
      const value = parsed();
      return value === null || chosenText() ? null : { value };
    }),
    beyond: computed(() => parsed() === null && source().trim() !== ''),
    toggle: () => chosenText.update((chosen) => !chosen),
    set: (next) => {
      const formatted = format(next);
      if (formatted !== control.props().value) control.committed.emit(formatted);
    },
  };
}

/**
 * The frame of a typed control: the projected controls for a value its parser
 * reads, the text form for one it does not (with a word saying so), and a
 * toggle between the two. The port of `Typed`
 * (`components/theme-editor/controls.tsx`), whose render function is the
 * content here.
 *
 * @example
 * <qt-typed-frame [typed]="typed" [control]="this">
 *   @if (typed.shown(); as shown) { … }
 * </qt-typed-frame>
 */
@Component({
  selector: 'qt-typed-frame',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TextControl],
  host: { class: 'block min-w-0 flex-1 space-y-1' },
  template: `
    @if (typed().shown() === null) {
      <qt-value-text [props]="control().props()" (committed)="control().committed.emit($event)" />
    }
    <ng-content />
    @if (typed().beyond()) {
      <p class="qt-text-xs qt-text-muted">This value is beyond the controls, so it is shown as written and left alone until you change it.</p>
    } @else {
      <button type="button" class="qt-button qt-button-ghost qt-button-sm" [attr.aria-label]="toggleLabel()" (click)="typed().toggle()">
        {{ typed().shown() === null ? 'Use the controls' : 'Edit as text' }}
      </button>
    }
  `,
})
export class TypedFrame {
  readonly typed = input.required<Pick<TypedValue<unknown>, 'shown' | 'beyond' | 'toggle'>>();
  readonly control = input.required<ValueControlBase>();

  protected readonly toggleLabel = computed(() => {
    const { label } = this.control().props();
    return this.typed().shown() === null ? `${label}: use the controls` : `${label}: edit as text`;
  });
}
