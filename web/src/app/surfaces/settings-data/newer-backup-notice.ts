import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** That a backup was made by a newer Quilltap, and what can be done with it here. */
@Component({
  selector: 'qt-newer-backup-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="qt-alert-warning">
      <p class="qt-label">This trunk was packed by a later edition of the House</p>
      <p class="qt-text-small mt-1 break-words">
        Quilltap {{ version() }} made this backup, and the edition before you is an earlier one. It therefore may not take the place of your present data: update Quilltap to {{ version() }} or later first. You may import it as new data instead, though any novelty this edition does not recognise will be left on the platform.
      </p>
    </div>
  `,
})
export class NewerBackupNotice {
  readonly version = input.required<string>();
}
