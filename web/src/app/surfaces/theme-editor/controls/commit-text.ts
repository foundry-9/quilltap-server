import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';

import { mintId, valueOf } from '../dom';

/**
 * A text field that commits on Enter or when it loses focus, and only text
 * `problem` finds nothing wrong with; Escape puts back `value`. A value
 * changed elsewhere replaces what it shows. The port of `CommitText`
 * (`components/theme-editor/controls.tsx`).
 */
@Component({
  selector: 'qt-commit-text',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <input
      type="text"
      class="qt-input w-full font-mono qt-text-xs"
      spellcheck="false"
      [value]="text()"
      [attr.placeholder]="placeholder() ?? null"
      [attr.list]="list() ?? null"
      [attr.aria-label]="label()"
      [attr.aria-invalid]="shown() ? 'true' : null"
      [attr.aria-describedby]="shown() ? errorId : null"
      (input)="text.set(valueOf($event))"
      (blur)="commit()"
      (keydown.enter)="$event.preventDefault(); commit()"
      (keydown.escape)="text.set(value())"
    />
    @if (shown(); as message) {
      <p [id]="errorId" class="qt-text-xs qt-text-destructive mt-1">{{ message }}</p>
    }
  `,
})
export class CommitText {
  readonly value = input.required<string>();
  readonly label = input.required<string>();
  /** What is wrong with a text, said under the field while it is; null when it may be committed. */
  readonly problem = input.required<(text: string) => string | null>();
  readonly placeholder = input<string>();
  /** The id of a `<datalist>` to offer. */
  readonly list = input<string>();

  readonly committed = output<string>();

  protected readonly errorId = mintId('text-error');
  protected readonly valueOf = valueOf;
  protected readonly text = linkedSignal(() => this.value());
  private readonly edited = computed(() => this.text().trim() !== this.value().trim());
  protected readonly shown = computed(() => {
    const text = this.text().trim();
    return this.edited() && text !== '' ? this.problem()(text) : null;
  });

  protected commit(): void {
    if (!this.edited()) return;
    const next = this.text().trim();
    if (next === '') {
      this.text.set(this.value());
      return;
    }
    if (this.problem()(next) !== null) return;
    this.committed.emit(next);
  }
}
