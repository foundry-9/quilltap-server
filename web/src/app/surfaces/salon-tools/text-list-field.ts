import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { normalizeProperty, type NormalizedProperty } from '@/lib/ui/salon/run-tool-schema';

/** A list of plain values: chips, and a box to add another with Enter or a comma (`TextListField` in React's `JsonSchemaForm`). */
@Component({
  selector: 'qt-chip-list-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="space-y-1.5">
      @if (items().length > 0) {
        <ul class="flex flex-wrap gap-1" [attr.aria-label]="label() + ': entries'">
          @for (item of items(); track $index) {
            <li class="qt-badge qt-badge-outline inline-flex items-center gap-1">
              <span class="break-all">{{ item }}</span>
              <button type="button" class="qt-text-secondary hover:qt-text-destructive" [attr.aria-label]="'Remove ' + item" (click)="removeAt($index)">×</button>
            </li>
          }
        </ul>
      }
      <div class="flex gap-2">
        <input
          #box
          [id]="fieldId()"
          [attr.aria-labelledby]="fieldId() + '-label'"
          [type]="numeric() ? 'number' : 'text'"
          class="qt-input qt-input-sm flex-1 text-sm"
          [disabled]="full()"
          [placeholder]="full() ? 'The list is full' : 'Type one and press Enter…'"
          (input)="draft.set(box.value)"
          (keydown)="key($event, box)"
          (blur)="add(box)"
        />
        <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="full() || draft().trim() === ''" (click)="add(box)">Add</button>
      </div>
    </div>
  `,
})
export class TextListField {
  /** The control's id; its visible label's is this with `-label` after it. */
  readonly fieldId = input.required<string>();
  readonly label = input.required<string>();
  readonly prop = input.required<NormalizedProperty>();
  readonly value = input<unknown>();
  readonly changed = output<unknown>();

  protected readonly draft = signal('');
  protected readonly items = computed<unknown[]>(() => {
    const value = this.value();
    return Array.isArray(value) ? value : [];
  });
  protected readonly numeric = computed(() =>
    ['number', 'integer'].includes(String(normalizeProperty(this.prop().items ?? {}).type)),
  );
  protected readonly full = computed(() => {
    const most = this.prop().maxItems;
    return most !== undefined && this.items().length >= most;
  });

  protected add(box: HTMLInputElement): void {
    const text = this.draft().trim();
    if (!text || this.full()) return;
    const entry: unknown = this.numeric() ? Number(text) : text;
    if (Number.isNaN(entry)) return;
    if (!this.items().some((item) => String(item) === String(entry))) this.changed.emit([...this.items(), entry]);
    this.draft.set('');
    box.value = '';
  }

  protected removeAt(at: number): void {
    const next = this.items().filter((_, index) => index !== at);
    this.changed.emit(next.length > 0 ? next : undefined);
  }

  protected key(event: KeyboardEvent, box: HTMLInputElement): void {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      this.add(box);
    } else if (event.key === 'Backspace' && this.draft() === '' && this.items().length > 0) {
      this.removeAt(this.items().length - 1);
    }
  }
}
