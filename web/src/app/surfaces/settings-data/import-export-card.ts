import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { Icon } from '../../ui/icon';
import { ExportDialog } from './export-dialog';
import { ImportDialog } from './import-dialog';

/** The Import / Export card: the port of `ImportExportCard` (`components/tools/import-export-card.tsx`). */
@Component({
  selector: 'qt-import-export-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ExportDialog, Icon, ImportDialog],
  host: { class: 'contents' },
  template: `
    <div class="qt-card p-6">
      <div class="flex items-start gap-4 mb-6">
        <div class="p-3 rounded-lg qt-bg-info/10">
          <qt-icon name="cloud-upload" class="h-8 w-8 qt-text-info" />
        </div>
        <div class="flex-1">
          <h2 class="qt-heading-2 qt-text mb-1">Import / Export</h2>
          <p class="qt-text-small">Export individual entity types or import from Quilltap export files (.qtap)</p>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          class="qt-button qt-button-primary flex items-center justify-center gap-2"
          (click)="exporting.set(true)"
        >
          <qt-icon name="download" class="h-5 w-5" />
          Export Data
        </button>
        <button
          type="button"
          class="qt-button qt-button-secondary flex items-center justify-center gap-2"
          (click)="importing.set(true)"
        >
          <qt-icon name="upload" class="h-5 w-5" />
          Import Data
        </button>
      </div>

      <qt-export-dialog [open]="exporting()" (closed)="exporting.set(false)" />
      <qt-import-dialog [open]="importing()" (closed)="importing.set(false)" />
    </div>
  `,
})
export class ImportExportCard {
  protected readonly exporting = signal(false);
  protected readonly importing = signal(false);
}
