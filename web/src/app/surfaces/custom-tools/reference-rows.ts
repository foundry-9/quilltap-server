import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, contentChild, input, output, signal, type TemplateRef } from '@angular/core';

import { withRefAt } from '@/lib/ui/custom-tools/effects';

import { Icon } from '../../ui/icon';

/** What a resolved row's chip is given: its item, its own reference and place, and the row's remove button to draw. */
export interface ReferenceChip<T> {
  item: T;
  ref: string;
  index: number;
  trash: TemplateRef<unknown>;
}

/**
 * The item list of a wardrobe or an Inventory side effect, one row for each
 * reference. One the vantage resolves is drawn as the caller's
 * `<ng-template #chip let-row>`; any other keeps its text box, with a note
 * when the vantage was read and did not hold it. The port of `ReferenceRows`.
 *
 * A row being typed in stays a text box until it is left: React turns it into
 * a chip the moment what is typed so far names something, and the rest of a
 * longer name goes nowhere.
 */
@Component({
  selector: 'qt-reference-rows',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgTemplateOutlet],
  host: { class: 'block space-y-1' },
  template: `
    @for (row of rows(); track $index; let index = $index) {
      <ng-template #trash>
        <button
          type="button"
          class="qt-button qt-button-ghost qt-button-sm"
          [disabled]="rows().length <= 1"
          [attr.title]="removeTitle()"
          [attr.aria-label]="removeTitle()"
          (click)="remove(index)"
        ><qt-icon name="trash" class="w-4 h-4" /></button>
      </ng-template>
      @if (row.item !== undefined && typing() !== index) {
        <ng-container [ngTemplateOutlet]="chip()" [ngTemplateOutletContext]="{ $implicit: { item: row.item, ref: row.ref, index, trash } }" />
      } @else {
        <div class="space-y-1">
          <div class="flex items-center gap-2 flex-wrap">
            <input
              #field
              type="text"
              class="qt-input flex-1 min-w-48"
              [class.qt-input-error]="hasErrors()"
              [value]="row.ref"
              [attr.maxlength]="maxLength()"
              [placeholder]="index === 0 ? firstPlaceholder() : nextPlaceholder()"
              [attr.aria-label]="noun() + ' ' + (index + 1)"
              (input)="typing.set(index); set(index, field.value)"
              (blur)="typing.set(null)"
            />
            @if (row.item === undefined && !row.templated && canFlagUnresolved() && row.ref.trim() !== '') {
              <span class="qt-badge qt-badge-secondary" [attr.data-testid]="unresolvedTestId()">{{ unresolvedText() }}</span>
            }
            <button type="button" class="qt-button qt-button-secondary qt-button-sm" [attr.title]="chooseTitle()" (click)="choose.emit(index)">Choose…</button>
            <ng-container [ngTemplateOutlet]="trash" />
          </div>
          @if (row.templated) {
            <p class="qt-hint">chosen at run time</p>
          }
        </div>
      }
    }
    <div class="flex items-center gap-2">
      <button
        type="button"
        class="qt-button qt-button-ghost qt-button-sm"
        [disabled]="rows().length >= max()"
        [attr.title]="rows().length >= max() ? atMaxTitle() : null"
        (click)="add()"
      ><qt-icon name="plus" class="w-3.5 h-3.5" /> {{ addLabel() }}</button>
      <span class="qt-hint">{{ hintLead() }} — <code class="font-mono">{{ placeholderExample }}</code> lets a parameter choose</span>
    </div>
  `,
})
export class ReferenceRows<T> {
  /** The references as the draft holds them; none is one blank row. */
  readonly refs = input.required<readonly string[]>();
  /** The item a reference names, if the vantage holds one. */
  readonly resolve = input.required<(ref: string) => T | undefined>();
  /** Whether a reference is a template, filled at run time. */
  readonly isTemplated = input.required<(ref: string) => boolean>();
  /** The vantage has been chosen and read, so what it does not hold may be said to be missing. */
  readonly canFlagUnresolved = input.required<boolean>();
  readonly unresolvedText = input.required<string>();
  readonly unresolvedTestId = input.required<string>();
  readonly max = input.required<number>();
  readonly maxLength = input.required<number>();
  readonly hasErrors = input.required<boolean>();
  /** What a row is called: "Item", "Object". */
  readonly noun = input.required<string>();
  readonly firstPlaceholder = input.required<string>();
  readonly nextPlaceholder = input.required<string>();
  readonly removeTitle = input.required<string>();
  readonly chooseTitle = input.required<string>();
  readonly addLabel = input.required<string>();
  readonly atMaxTitle = input.required<string>();
  /** What a reference may be, in words. */
  readonly hintLead = input.required<string>();

  readonly changed = output<string[]>();
  readonly choose = output<number>();

  protected readonly chip = contentChild.required<TemplateRef<unknown>>('chip');
  /** The row a person is typing in. */
  protected readonly typing = signal<number | null>(null);
  protected readonly placeholderExample = '{{params.x}}';
  protected readonly rows = computed(() => {
    const refs = this.refs();
    return (refs.length > 0 ? refs : ['']).map((ref) => ({
      ref,
      item: this.resolve()(ref),
      templated: this.isTemplated()(ref),
    }));
  });

  protected set(index: number, value: string): void {
    this.changed.emit(withRefAt(this.refs(), index, value));
  }

  protected add(): void {
    this.changed.emit([...this.rows().map((row) => row.ref), '']);
  }

  protected remove(index: number): void {
    this.changed.emit(this.refs().filter((_, i) => i !== index));
  }
}
