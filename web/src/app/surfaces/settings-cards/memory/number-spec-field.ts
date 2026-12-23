import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import { CONTROLLED } from '../shared/controlled';

/** A number's name, its explanation and its bounds. */
export interface NumberSpec {
  label: string;
  help: string;
  min: number;
  max?: number;
  step: number;
  integer: boolean;
}

/**
 * One number of a memory settings document: typed here, checked against its
 * bounds and saved on blur. What is out of bounds goes back, and the document's
 * error line says what was wanted. The field React's memory cards each write out
 * (`MemoryConsolidationParticulars`, `MemoryExtractionLimitsSection`).
 */
@Component({
  selector: 'qt-number-spec-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED],
  host: { class: 'block space-y-1' },
  template: `
    <label class="block qt-text-label" [attr.for]="fieldId()">{{ spec().label }}</label>
    <input
      type="number"
      class="qt-input"
      [id]="fieldId()"
      [min]="spec().min"
      [attr.max]="spec().max ?? null"
      [step]="spec().step"
      [disabled]="disabled()"
      [qtValue]="draft() ?? value()"
      (qtValueChange)="draft.set($event)"
      (qtCommit)="commit()"
    />
    <p class="qt-text-xs qt-text-muted">{{ spec().help }}</p>
  `,
})
export class NumberSpecField {
  readonly spec = input.required<NumberSpec>();
  readonly fieldId = input.required<string>();
  readonly value = input.required<number>();
  readonly disabled = input(false);
  /** A changed number, in bounds. */
  readonly committed = output<number>();
  /** Why an entry was refused. */
  readonly refused = output<string>();

  /** The entry under way; null shows the value in force. */
  protected readonly draft = signal<string | null>(null);

  protected commit(): void {
    const typed = this.draft()?.trim();
    if (typed === undefined) return;
    this.draft.set(null);
    const { label, min, max, integer } = this.spec();
    const value = Number(typed);
    const outside = typed === '' || !Number.isFinite(value) || value < min || (max !== undefined && value > max);
    if (outside || (integer && !Number.isInteger(value))) {
      const kind = integer ? 'a whole number' : 'a number';
      const range = max !== undefined ? `between ${min} and ${max}` : `of at least ${min}`;
      this.refused.emit(`${label} must be ${kind} ${range}`);
      return;
    }
    if (value !== this.value()) this.committed.emit(value);
  }
}
