import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * Shown by a card with no number dial when its GET said `damaged`: what the
 * card shows was salvaged, and the server runs on the default until it is
 * saved. Projected: what that means for this setting. The button is there
 * because such a card otherwise saves only a change.
 *
 * @example
 * @if (damaged()) {
 *   <qt-damaged-setting-notice [saving]="saving()" (save)="saveAsShown()">Until then, no phrase is forbidden.</qt-damaged-setting-notice>
 * }
 */
@Component({
  selector: 'qt-damaged-setting-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="space-y-2">
      <p class="qt-text-small qt-text-warning" role="status">
        The saved value was damaged. This is what could be salvaged of it, and it does not take effect until it is saved afresh. <ng-content />
      </p>
      <button type="button" class="qt-button-secondary" [disabled]="saving()" (click)="save.emit()">Save as shown</button>
    </div>
  `,
})
export class DamagedSettingNotice {
  readonly saving = input(false);
  readonly save = output<void>();
}
