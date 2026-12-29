import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { SUMMARY_ROWS, TEMPLATE_ROWS, getTotalCount, type DeleteSummary } from '@/lib/backup/delete-summary';
import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';

import { PageNavigator } from '../../../startup/page-navigator';
import { Autofocus } from '../../../ui/autofocus';
import { DestructiveActions } from '../../../ui/destructive-actions';
import { Icon } from '../../../ui/icon';
import { ModalTitleIcon } from '../../../ui/modal';
import { Spinner } from '../../../ui/spinner';
import { ToastService } from '../../../ui/toast.service';
import { WizardFooter, WizardModal } from '../../../ui/wizard-modal';
import { CONTROLLED } from '../shared/controlled';

/**
 * The Delete All Data card: what would go, counted; the word DELETE typed out;
 * then the deletion. However the finished dialog is left, the page is loaded
 * afresh, since every list and open tab still holds what is gone (#349).
 */
@Component({
  selector: 'qt-delete-all-data-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, CONTROLLED, DestructiveActions, Icon, ModalTitleIcon, Spinner, WizardFooter, WizardModal],
  host: { class: 'block' },
  template: `
    <div class="qt-card p-6">
      <div class="flex items-start gap-4 mb-6">
        <div class="flex-1">
          <h2 class="qt-heading-2 qt-text mb-1">Delete All Data</h2>
          <p class="qt-text-small">
            Permanently delete all your data including characters (the ones you play among them), chats, files and API keys. This action cannot be undone. The database safety copies in the instance&apos;s data/backups folder are left where they are; remove that folder by hand if nothing at all should remain.
          </p>
        </div>
        <div class="flex-shrink-0 qt-text-destructive"><qt-icon name="trash" class="w-8 h-8" /></div>
      </div>

      <button type="button" class="qt-button qt-button-secondary hover:qt-text-destructive" (click)="open()">
        Delete All Data
      </button>
    </div>

    @if (step(); as current) {
      <qt-wizard-modal
        role="alertdialog"
        maxWidth="md"
        [title]="current === 'complete' ? 'Deletion Complete' : 'Delete All Data'"
        [busy]="current === 'deleting'"
        [dirty]="false"
        (closed)="close()"
      >
        <span qtModalTitleIcon class="w-10 h-10 qt-bg-destructive/10 rounded-full flex items-center justify-center">
          <qt-icon name="alert-triangle" class="w-5 h-5 qt-text-destructive" />
        </span>

        @switch (current) {
          @case ('preview') {
            @if (loading()) {
              <div class="qt-loading-state"><qt-spinner svgClass="w-8 h-8 qt-text-secondary" /></div>
            } @else if (preview(); as summary) {
              <div class="space-y-4">
                <p class="qt-text-small">The following data will be permanently deleted:</p>
                <div class="qt-bg-muted/50 rounded-lg p-4 space-y-2 text-sm">
                  @for (row of rowsOf(summary); track row.label) {
                    <div class="flex justify-between">
                      <span class="qt-text-secondary">{{ row.label }}</span>
                      <span class="qt-text-primary">{{ row.value }}</span>
                    </div>
                  }
                  @if (summary.archiveBundles > 0) {
                    <div class="flex justify-between">
                      <span class="qt-text-secondary">Archived Character Bundles</span>
                      <span class="qt-text-primary">{{ summary.archiveBundles }} {{ keepArchives() ? '(kept)' : '' }}</span>
                    </div>
                  }
                  <div class="border-t qt-border-default pt-2 mt-2">
                    <div class="flex justify-between font-semibold">
                      <span class="qt-text">Total Items</span>
                      <span class="qt-text-destructive">{{ totalOf(summary) }}</span>
                    </div>
                  </div>
                </div>
                @if (summary.archiveBundles > 0) {
                  <div class="qt-bg-muted/50 border qt-border-default rounded-lg p-3 space-y-2">
                    <label class="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        class="mt-0.5 w-4 h-4 rounded qt-focus-ring"
                        [qtChecked]="keepArchives()"
                        (qtCheckedChange)="keepArchives.set($event)"
                      />
                      <span class="text-sm qt-text-primary">
                        Leave the archived-character bundles on the shelf ({{ summary.archiveBundles }}
                        {{ summary.archiveBundles === 1 ? 'file' : 'files' }})
                      </span>
                    </label>
                    <p class="qt-text-xs qt-text-secondary">
                      Their character records perish with everything else, so what remains is a loose bundle apiece — each may be imported afresh, but none can simply be woken. Untick to sweep the shelf bare as well.
                    </p>
                  </div>
                }
                @for (warning of summary.warnings ?? []; track warning) {
                  <div class="qt-alert-warning" role="status">{{ warning }}</div>
                }
                <div class="qt-bg-destructive/10 border qt-border-destructive/30 rounded-lg p-3">
                  <p class="text-sm qt-text-destructive font-medium">
                    This action cannot be undone. All your data will be permanently deleted.
                  </p>
                </div>
              </div>
            } @else if (error(); as message) {
              <div class="p-3 qt-bg-destructive/10 border qt-border-destructive/30 rounded-lg">
                <p class="text-sm qt-text-destructive">{{ message }}</p>
              </div>
            }
          }
          @case ('confirm') {
            <div class="space-y-4">
              <p class="qt-text-small">
                To confirm deletion, please type
                <span class="font-mono font-semibold qt-text-destructive">DELETE</span> below:
              </p>
              <input
                type="text"
                qtAutofocus
                class="qt-input"
                placeholder="Type DELETE to confirm"
                aria-label="Type DELETE to confirm"
                [qtValue]="typed()"
                (qtValueChange)="typed.set($event.toUpperCase())"
              />
              @if (error(); as message) {
                <div class="p-3 qt-bg-destructive/10 border qt-border-destructive/30 rounded-lg">
                  <p class="text-sm qt-text-destructive">{{ message }}</p>
                </div>
              }
            </div>
          }
          @case ('deleting') {
            <div class="flex flex-col items-center justify-center py-8 space-y-4">
              <qt-spinner class="block" svgClass="w-12 h-12 qt-text-destructive" />
              <p class="qt-text-small">Deleting all data...</p>
            </div>
          }
          @case ('complete') {
            @if (deleted(); as summary) {
              <div class="space-y-4">
                <div class="flex items-center justify-center">
                  @if (summary.warnings?.length) {
                    <qt-icon name="alert-triangle" class="w-8 h-8 qt-text-warning" />
                  } @else {
                    <div class="w-16 h-16 qt-bg-success/10 rounded-full flex items-center justify-center">
                      <qt-icon name="check" class="w-8 h-8 qt-text-success" />
                    </div>
                  }
                </div>
                <p class="text-center qt-text-small">
                  {{ summary.warnings?.length ? 'Deleted' : 'Successfully deleted' }} {{ totalOf(summary) }} items from your account.
                </p>
                @if (summary.archiveBundlesKept && summary.archiveBundles > 0) {
                  <p class="text-center qt-text-xs">
                    {{ summary.archiveBundles }} archived-character
                    {{ summary.archiveBundles === 1 ? 'bundle remains' : 'bundles remain' }} on the shelf, ready for import.
                  </p>
                }
                @for (warning of summary.warnings ?? []; track warning) {
                  <div class="qt-alert-warning" role="status">{{ warning }}</div>
                }
                @if (summary.warnings?.length) {
                  <p class="text-center qt-text-xs">
                    The sweep did not go off entirely as planned, and some of your data may still be here. The note above says what went amiss.
                  </p>
                } @else {
                  <p class="text-center qt-text-xs">
                    Your account is now clean. You can start fresh or restore from a backup.
                  </p>
                }
              </div>
            }
          }
        }

        <ng-container qtWizardFooter>
          @switch (current) {
            @case ('preview') {
              <button type="button" class="qt-button qt-button-secondary" (click)="close()">Cancel</button>
              <button
                type="button"
                class="qt-button qt-button-primary"
                [disabled]="loading() || !anything()"
                (click)="proceed()"
              >
                Continue
              </button>
            }
            @case ('confirm') {
              <qt-destructive-actions
                confirmLabel="Delete everything"
                cancelLabel="Back"
                [confirmDisabled]="typed() !== 'DELETE'"
                [focusCancel]="false"
                (confirmed)="destroy()"
                (cancelled)="step.set('preview')"
              />
            }
            @case ('complete') {
              <button type="button" class="qt-button qt-button-primary" (click)="close()">Done</button>
            }
          }
        </ng-container>
      </qt-wizard-modal>
    }
  `,
})
export class DeleteAllDataCard {
  private readonly toasts = inject(ToastService);
  private readonly page = inject(PageNavigator);

  /** The dialog's step, or null while it is shut. */
  protected readonly step = signal<'preview' | 'confirm' | 'deleting' | 'complete' | null>(null);
  protected readonly preview = signal<DeleteSummary | null>(null);
  protected readonly deleted = signal<DeleteSummary | null>(null);
  protected readonly loading = signal(false);
  protected readonly typed = signal('');
  protected readonly keepArchives = signal(true);
  protected readonly error = signal<string | null>(null);

  protected readonly totalOf = getTotalCount;
  protected readonly anything = computed(() => {
    const preview = this.preview();
    return preview !== null && getTotalCount(preview) > 0;
  });

  /** The counted rows; the templates' two show together, and only when either has any. */
  protected rowsOf(summary: DeleteSummary): { label: string; value: number }[] {
    const templates = TEMPLATE_ROWS.some((row) => row.count(summary) > 0) ? TEMPLATE_ROWS : [];
    return [...SUMMARY_ROWS, ...templates].map((row) => ({ label: row.label, value: row.count(summary) }));
  }

  protected close(): void {
    if (this.step() === 'deleting') return;
    if (this.step() === 'complete') {
      this.page.reload();
      return;
    }
    this.step.set(null);
  }

  protected async open(): Promise<void> {
    this.step.set('preview');
    this.preview.set(null);
    this.deleted.set(null);
    this.typed.set('');
    this.keepArchives.set(true);
    this.error.set(null);
    this.loading.set(true);
    try {
      const { summary } = await apiFetch<{ summary: DeleteSummary }>('/api/v1/system/tools?action=delete-data-preview');
      this.preview.set(summary);
    } catch (error) {
      const message =
        error instanceof ApiFetchError ? 'Failed to load data preview' : getErrorMessage(error, 'Failed to load preview');
      this.error.set(message);
      console.error('Failed to load delete preview', { error: message });
    } finally {
      this.loading.set(false);
    }
  }

  protected proceed(): void {
    this.typed.set('');
    this.step.set('confirm');
  }

  protected async destroy(): Promise<void> {
    if (this.typed() !== 'DELETE') return;
    this.step.set('deleting');
    this.error.set(null);
    try {
      const { summary } = await apiFetch<{ summary: DeleteSummary }>('/api/v1/system/tools?action=delete-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'DELETE_ALL_MY_DATA', keepArchivedCharacterBundles: this.keepArchives() }),
      });
      this.deleted.set(summary);
      this.step.set('complete');
      if (summary.warnings?.length) this.toasts.warning('The deletion is finished, but not everything went as planned');
      else this.toasts.success('All data has been deleted');
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to delete data');
      this.error.set(message);
      this.step.set('confirm');
      console.error('Data deletion failed', { error: message });
      this.toasts.error(message);
    }
  }
}
