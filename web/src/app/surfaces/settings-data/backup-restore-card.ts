import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';

import { PageNavigator } from '../../startup/page-navigator';
import { Icon } from '../../ui/icon';
import { BackupDialog } from './backup-dialog';
import { RestoreDialog } from './restore-dialog';

/** The Backup & Restore card: the port of `BackupRestoreCard` (`components/tools/backup-restore-card.tsx`). */
@Component({
  selector: 'qt-backup-restore-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BackupDialog, Icon, RestoreDialog],
  host: { class: 'contents' },
  template: `
    <div class="qt-card p-6">
      <div class="flex items-start gap-4 mb-6">
        <div class="flex-1">
          <h2 class="qt-heading-2 qt-text mb-1">Backup &amp; Restore</h2>
          <p class="qt-text-small">Download a complete backup or restore from a previous backup file</p>
        </div>
        <div class="flex-shrink-0 qt-text-brand">
          <qt-icon name="upload" class="w-8 h-8" />
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          class="qt-button qt-button-primary flex items-center justify-center gap-2"
          (click)="backingUp.set(true)"
        >
          <qt-icon name="upload" class="w-5 h-5" />
          Create Backup
        </button>
        <button
          type="button"
          class="qt-button qt-button-secondary flex items-center justify-center gap-2"
          (click)="restoring.set(true)"
        >
          <qt-icon name="download" class="w-5 h-5" />
          Restore from Backup
        </button>
      </div>

      <div class="mt-6 p-4 qt-bg-muted/30 rounded-lg">
        <p class="qt-text-small">
          Backups include all your characters, chats, files, settings, and plugins. Store your backup files safely - they contain everything needed to restore your Quilltap environment.
        </p>
      </div>

      <qt-backup-dialog [open]="backingUp()" (closed)="backingUp.set(false)" />
      <!-- Everything on screen was read before the restore, so the page is loaded again. -->
      <qt-restore-dialog [open]="restoring()" (closed)="restoring.set(false)" (restored)="page.reload()" />
    </div>
  `,
})
export class BackupRestoreCard {
  protected readonly backingUp = signal(false);
  protected readonly restoring = signal(false);
  protected readonly page = inject(PageNavigator);
}
