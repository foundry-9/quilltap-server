import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * Move up, move down and remove, for one item of a list. The port of
 * `ItemButtons` (`components/theme-editor/controls.tsx`).
 */
@Component({
  selector: 'qt-item-buttons',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex gap-1 flex-shrink-0' },
  template: `
    <button type="button" class="qt-button qt-button-ghost qt-button-sm" [disabled]="index() === 0" [attr.aria-label]="'Move ' + label() + ' up'" (click)="moved.emit(-1)">↑</button>
    <button type="button" class="qt-button qt-button-ghost qt-button-sm" [disabled]="index() === count() - 1" [attr.aria-label]="'Move ' + label() + ' down'" (click)="moved.emit(1)">↓</button>
    <button type="button" class="qt-button qt-button-ghost qt-button-sm" [disabled]="!removable()" [attr.aria-label]="'Remove ' + label()" (click)="removed.emit()">✕</button>
  `,
})
export class ItemButtons {
  readonly label = input.required<string>();
  readonly index = input.required<number>();
  readonly count = input.required<number>();
  readonly removable = input(true);

  /** Moved by this many places. */
  readonly moved = output<number>();
  readonly removed = output<void>();
}
