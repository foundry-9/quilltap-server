import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';

import { ToastService } from '../../ui/toast.service';
import { WizardModal, type WizardPrimaryAction } from '../../ui/wizard-modal';
import { downloadNewBackup } from './data-requests';
import { ErrorBox } from './error-box';
import { WarningList } from './warning-list';

/**
 * Makes a backup and saves it. It stays mounted while closed, so the Compact
 * tick is remembered between openings. A backup that could not carry
 * everything is saved all the same, and the dialog stays to say what it lacks.
 */
@Component({
  selector: 'qt-backup-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorBox, WarningList, WizardModal],
  host: { class: 'contents' },
  template: `
    <qt-wizard-modal
      [open]="open()"
      title="Create Backup"
      description="Create a complete backup of your Quilltap data"
      [busy]="loading()"
      [dirty]="false"
      maxWidth="md"
      [primary]="primary()"
      (primaryClicked)="create()"
      (closed)="close()"
    >
      <div class="space-y-4">
        <div class="p-4 qt-bg-muted/50 rounded-lg">
          <p class="text-sm qt-text-primary mb-2">Your backup will include:</p>
          <ul class="qt-text-small space-y-1 list-disc list-inside">
            <li>All characters, chats, and messages</li>
            <li>Memories and relationships</li>
            <li>All uploaded files and images</li>
            <li>Connection, image, and embedding profiles</li>
            <li>Templates, projects, and character groups</li>
            <li>Plugin configurations and npm plugins</li>
          </ul>
        </div>

        <label class="flex items-start gap-3 cursor-pointer">
          <input
            #tick
            type="checkbox"
            class="w-4 h-4 mt-0.5"
            [checked]="compact()"
            [disabled]="loading()"
            (change)="compact.set(tick.checked)"
          />
          <span>
            <span class="text-sm qt-text-primary">Compact backup</span>
            <span class="block qt-text-small qt-text-secondary">
              A considerably slimmer archive — the search indexes are left behind and rebuilt after restoring. Everything you have written travels either way.
            </span>
          </span>
        </label>

        @if (error(); as message) {
          <qt-data-error-box [message]="message" />
        }
        @if (leftOut().length) {
          <qt-data-warning-list heading="Your backup was saved, but these could not be packed" [warnings]="leftOut()" />
        }
      </div>
    </qt-wizard-modal>
  `,
})
export class BackupDialog {
  readonly open = input.required<boolean>();
  readonly closed = output<void>();

  // Full fidelity is the default: a backup restores the same instance, so its
  // search indexes are still valid on arrival, and rebuilding them costs time
  // and money exactly when a person is recovering from something.
  protected readonly compact = signal(false);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  /** What the backup just saved could not carry. */
  protected readonly leftOut = signal<string[]>([]);

  protected readonly primary = computed<WizardPrimaryAction>(() =>
    this.loading() ? { label: 'Creating Backup...', disabled: true, spinner: 'w-4 h-4' } : { label: 'Download Backup' },
  );

  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected close(): void {
    this.error.set(null);
    this.leftOut.set([]);
    this.closed.emit();
  }

  protected async create(): Promise<void> {
    if (this.loading()) return;
    this.error.set(null);
    this.leftOut.set([]);
    this.loading.set(true);
    try {
      const { saved, warnings } = await downloadNewBackup(this.compact());
      if (warnings.length > 0) {
        this.toasts.warning('The backup was saved, but some of it could not be packed');
        this.leftOut.set(warnings);
        return;
      }
      if (saved) this.toasts.success('Backup downloaded successfully');
      // Its tab may have been closed while the backup was made.
      if (!this.destroyRef.destroyed) this.closed.emit();
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to create backup');
      this.error.set(message);
      console.error('Backup creation failed', { error: message, errorType: error instanceof Error ? error.name : typeof error });
      this.toasts.error(message);
    } finally {
      this.loading.set(false);
    }
  }
}
