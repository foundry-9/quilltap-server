import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { elementId } from './element-id';

/**
 * A per-character tri-state (inherit, on, off) as a labelled select that saves
 * on change and says what *Inherit* comes to now. The description is the
 * content. The port of `TriStateSelect`
 * (`app/aurora/[id]/components/TriStateSelect.tsx`).
 */
@Component({
  selector: 'qt-tri-state-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-1' },
  template: `
    <label [attr.for]="id" class="block qt-text-label">{{ label() }}</label>
    <p class="text-xs qt-text-secondary"><ng-content /></p>
    <select #choice [id]="id" class="qt-select max-w-md" [value]="current()" [disabled]="disabled()" (change)="choose(choice.value)">
      <option value="inherit" [selected]="current() === 'inherit'">Inherit{{ inheritedText() }}</option>
      <option value="on" [selected]="current() === 'on'">{{ onLabel() }}</option>
      <option value="off" [selected]="current() === 'off'">{{ offLabel() }}</option>
    </select>
    @if (current() === 'inherit' && inherited() !== null) {
      <p class="text-xs qt-text-secondary">Inherited from {{ inheritedFrom() }}: {{ inheritedWord() }}.</p>
    }
  `,
})
export class TriStateSelect {
  readonly label = input.required<string>();
  readonly value = input.required<boolean | null | undefined>();
  /** What *Inherit* comes to right now, or null while unknown. */
  readonly inherited = input.required<boolean | null>();
  /** Where the inherited value comes from ("the Chat settings", "the house default"). */
  readonly inheritedFrom = input.required<string>();
  readonly onLabel = input('Enabled');
  readonly offLabel = input('Disabled');
  readonly disabled = input(false);
  readonly changed = output<boolean | null>();

  protected readonly id = elementId('tri-state');
  protected readonly current = computed(() => (this.value() === true ? 'on' : this.value() === false ? 'off' : 'inherit'));
  protected readonly inheritedWord = computed(() => (this.inherited() ? this.onLabel() : this.offLabel()).toLowerCase());
  protected readonly inheritedText = computed(() => (this.inherited() === null ? '' : ` — currently ${this.inheritedWord()}`));

  protected choose(value: string): void {
    this.changed.emit(value === 'on' ? true : value === 'off' ? false : null);
  }
}

/**
 * A labelled checkbox that saves on change; the description is the content.
 * The port of `ToggleRow` (the same React file).
 */
@Component({
  selector: 'qt-toggle-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="flex items-start justify-between gap-4">
      <div class="flex-1">
        <label [attr.for]="id" class="block qt-text-label">{{ label() }}</label>
        <div class="text-xs qt-text-secondary mt-1"><ng-content /></div>
      </div>
      <input
        #box
        [id]="id"
        type="checkbox"
        class="qt-checkbox h-5 w-5 flex-shrink-0"
        [checked]="checked()"
        [disabled]="disabled()"
        (change)="changed.emit(box.checked)"
      />
    </div>
  `,
})
export class ToggleRow {
  readonly label = input.required<string>();
  readonly checked = input.required<boolean>();
  readonly disabled = input(false);
  readonly changed = output<boolean>();

  protected readonly id = elementId('toggle');
}
