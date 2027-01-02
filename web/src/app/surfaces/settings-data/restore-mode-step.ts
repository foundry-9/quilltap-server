import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { BackupUnreadPart } from '@/lib/backup/types';
import type { RestoreMode } from '@/lib/ui/restore/types';

import { ErrorBox } from './error-box';
import { NewerBackupNotice } from './newer-backup-notice';

/**
 * How a backup comes back: beside what is here, or in its place, which needs
 * its own box ticked, and a second one when the backup is missing parts of
 * what the replacing would delete. A backup from a newer Quilltap cannot take
 * the place of what is here, so that choice is closed and the reason is given.
 */
@Component({
  selector: 'qt-restore-mode-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorBox, NewerBackupNotice],
  host: { class: 'contents' },
  template: `
    <div class="space-y-4">
      @if (newerVersion(); as version) {
        <qt-newer-backup-notice [version]="version" />
      }
      <div class="space-y-3">
        <label
          class="flex items-start p-4 border-2 rounded-lg transition-colors"
          [class.cursor-pointer]="!newerVersion()"
          [class.cursor-not-allowed]="!!newerVersion()"
          [class]="mode() === 'replace' ? 'qt-border-destructive qt-bg-destructive/10' : 'qt-border-default qt-bg-default'"
        >
          <input
            type="radio"
            name="mode"
            value="replace"
            class="mt-1"
            [checked]="mode() === 'replace'"
            [disabled]="!!newerVersion()"
            (change)="modeChange.emit('replace')"
          />
          <div class="ml-3 flex-1">
            <p class="text-sm" [class]="newerVersion() ? 'qt-text-muted' : 'qt-text-primary'">Replace Existing Data</p>
            <p class="qt-text-xs mt-1">Delete all your current data and replace with backup</p>
          </div>
        </label>

        <label
          class="flex items-start p-4 border-2 rounded-lg cursor-pointer transition-colors"
          [class]="mode() === 'import' ? 'qt-border-primary qt-bg-primary/10' : 'qt-border-default qt-bg-default'"
        >
          <input
            type="radio"
            name="mode"
            value="import"
            class="mt-1"
            [checked]="mode() === 'import'"
            (change)="modeChange.emit('import')"
          />
          <div class="ml-3 flex-1">
            <p class="text-sm qt-text-primary">Import as New Data</p>
            <p class="qt-text-xs mt-1">Keep your existing data and import backup with regenerated IDs</p>
          </div>
        </label>
      </div>

      @if (mode() === 'replace') {
        <div class="qt-bg-destructive/10 border qt-border-destructive rounded-lg p-4">
          <p class="qt-text-destructive mb-3">Warning: This will DELETE all your current data!</p>
          <label class="flex items-center gap-2 cursor-pointer">
            <input
              #sure
              type="checkbox"
              class="w-4 h-4 qt-text-destructive rounded qt-focus-ring"
              [checked]="confirmed()"
              (change)="confirmedChange.emit(sure.checked)"
            />
            <span class="text-sm qt-text-destructive">I understand this action cannot be undone</span>
          </label>
        </div>
        @if (missing().length > 0) {
          <div class="qt-bg-destructive/10 border qt-border-destructive rounded-lg p-4">
            <p class="qt-text-destructive mb-2">This trunk was packed with a few items missing</p>
            <p class="text-sm qt-text-primary">
              When the backup was made, the following could not be read, and so did not make the journey:
            </p>
            <ul class="list-disc list-inside text-sm qt-text-primary my-2">
              @for (part of missing(); track $index) {
                <li>{{ part.contents }}</li>
              }
            </ul>
            <p class="qt-text-xs qt-text-secondary mb-3">
              Replacing will sweep away whatever of theirs you possess at present, and this backup has nothing to set in the empty places. Importing as new data disturbs none of it.
            </p>
            <label class="flex items-start gap-2 cursor-pointer">
              <input
                #lose
                type="checkbox"
                class="mt-0.5 w-4 h-4 qt-text-destructive rounded qt-focus-ring"
                [checked]="missingAccepted()"
                (change)="missingAcceptedChange.emit(lose.checked)"
              />
              <span class="text-sm qt-text-destructive">I accept that these will be deleted and that this backup cannot bring them back</span>
            </label>
          </div>
        }
        <div class="qt-bg-muted/50 border qt-border-default rounded-lg p-4 space-y-2">
          <label class="flex items-start gap-2 cursor-pointer">
            <input
              #keep
              type="checkbox"
              class="mt-0.5 w-4 h-4 rounded qt-focus-ring"
              [checked]="keepBundles()"
              (change)="keepBundlesChange.emit(keep.checked)"
            />
            <span class="text-sm qt-text-primary">Leave any archived-character bundles on the shelf</span>
          </label>
          <p class="qt-text-xs qt-text-secondary">
            The wipe that precedes the restore will spare each archived character's .qtap bundle. Their character records are replaced with the backup's like everything else, so a spared bundle is a loose one — importable afresh, but not simply woken. Untick to sweep the shelf bare as well.
          </p>
        </div>
      }

      @if (error(); as message) {
        <qt-data-error-box [message]="message" />
      }
    </div>
  `,
})
export class RestoreModeStep {
  readonly mode = input.required<RestoreMode>();
  readonly confirmed = input.required<boolean>();
  readonly missing = input.required<readonly BackupUnreadPart[]>();
  readonly missingAccepted = input.required<boolean>();
  readonly keepBundles = input.required<boolean>();
  /** The version that made the backup, when it is newer than this one. */
  readonly newerVersion = input<string | null>(null);
  readonly error = input.required<string | null>();

  readonly modeChange = output<RestoreMode>();
  readonly confirmedChange = output<boolean>();
  readonly missingAcceptedChange = output<boolean>();
  readonly keepBundlesChange = output<boolean>();
}
