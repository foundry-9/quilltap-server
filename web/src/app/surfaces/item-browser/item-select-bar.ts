import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * The select-mode bar of a folder-of-items browser: how many are selected,
 * the filing buttons the browser supplies (the projected content), and
 * Cancel. The port of `ItemSelectBar` (`components/item-browser/ItemSelectBar.tsx`).
 */
@Component({
  selector: 'qt-item-select-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // `contents`, so the bar sticks to the list and not to a box of its own height.
  host: { class: 'contents' },
  template: `
    <div
      class="mt-2 flex items-center justify-between gap-2 rounded border qt-border-default qt-bg-default px-3 py-2 shadow-sm"
      [class]="sticky() ? 'sticky bottom-0' : ''"
      [attr.data-testid]="testId()"
    >
      <span class="qt-text-xs qt-text-secondary">{{ count() }} selected</span>
      <div class="flex items-center gap-2">
        <ng-content />
        <button type="button" class="qt-button-ghost qt-button-sm" (click)="cancelled.emit()">Cancel</button>
      </div>
    </div>
  `,
})
export class ItemSelectBar {
  readonly count = input.required<number>();
  /** Stick to the bottom of a scrolling list. */
  readonly sticky = input.required<boolean>();
  /** `data-testid`, e.g. `wardrobe-select-bar`. */
  readonly testId = input.required<string>();

  readonly cancelled = output<void>();
}
