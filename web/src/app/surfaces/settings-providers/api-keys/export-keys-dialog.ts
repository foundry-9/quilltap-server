import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import {
  INITIAL_EXPORT_STATE,
  exportPassphraseError,
  exportPassphraseIsValid,
  type ExportFile,
  type ExportState,
} from '@/lib/ui/api-keys';

import { triggerDownload } from '../../../data/file-download';
import { ErrorAlert } from '../../../ui/error-alert';
import { FormActions } from '../../../ui/form-actions';
import { Modal, ModalFooter } from '../../../ui/modal';

let nextDialogId = 0;

/**
 * Exports every API key to a file encrypted with a passphrase. The file holds
 * ciphertext only, and is saved without being shown. The caller mounts it per
 * opening.
 */
@Component({
  selector: 'qt-export-keys-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, FormActions, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    @let now = state();
    <qt-modal
      title="Export API Keys"
      [dirty]="typed()"
      [closeOnClickOutside]="now.step !== 'exporting'"
      [closeOnEscape]="now.step !== 'exporting'"
      (closed)="closed.emit()"
    >
      @if (now.error) {
        <qt-error-alert [message]="now.error" rootClass="mb-4" />
      }

      @switch (now.step) {
        @case ('passphrase') {
          <div class="space-y-4">
            <p class="qt-text-primary">
              You are about to export {{ keyCount() }} API key{{ keyCount() !== 1 ? 's' : '' }}. Enter a passphrase to encrypt the export file.
            </p>

            <div class="p-3 rounded-lg qt-bg-warning/10 border qt-border-warning">
              <p class="qt-text-small qt-text-warning">
                <strong>Important:</strong> Keep this passphrase safe. You will need it to import these keys later. If you forget the passphrase, the export file cannot be decrypted.
              </p>
            </div>

            <div>
              <label [attr.for]="id + '-passphrase'" class="block qt-text-label mb-2">Passphrase *</label>
              <input
                #passphrase
                type="password"
                class="qt-input"
                placeholder="Enter a strong passphrase (min 8 characters)"
                data-autofocus
                [id]="id + '-passphrase'"
                [value]="now.passphrase"
                (input)="patch({ passphrase: passphrase.value, error: null })"
              />
            </div>

            <div>
              <label [attr.for]="id + '-confirm'" class="block qt-text-label mb-2">Confirm Passphrase *</label>
              <input
                #confirm
                type="password"
                class="qt-input"
                placeholder="Confirm your passphrase"
                [id]="id + '-confirm'"
                [value]="now.passphraseConfirm"
                (input)="patch({ passphraseConfirm: confirm.value, error: null })"
              />
              @if (passphraseError(); as message) {
                <p class="qt-text-xs mt-1 qt-text-destructive">{{ message }}</p>
              }
            </div>
          </div>
        }
        @case ('exporting') {
          <div class="flex flex-col items-center justify-center py-8">
            <div class="animate-spin rounded-full h-8 w-8 border-b-2 qt-border-primary mb-4"></div>
            <p class="qt-text-primary">Exporting API keys...</p>
          </div>
        }
        @case ('complete') {
          <div class="text-center py-8">
            <div class="text-4xl mb-4">✓</div>
            <p class="qt-text-primary font-medium mb-2">Export completed successfully!</p>
            <p class="qt-text-small">Your API keys have been downloaded. Keep the file and passphrase secure.</p>
          </div>
        }
        @case ('error') {
          <div class="text-center py-8">
            <p class="qt-text-primary mb-4">Export failed. Please try again.</p>
            <button type="button" class="qt-button-secondary" (click)="reset()">Try Again</button>
          </div>
        }
      }

      <ng-container qtModalFooter>
        @if (now.step === 'passphrase') {
          <qt-form-actions
            submitLabel="Export Keys"
            [disabled]="!valid()"
            (cancelled)="closed.emit()"
            (submitted)="runExport()"
          />
        } @else if (now.step !== 'exporting') {
          <button type="button" class="qt-button-primary" (click)="closed.emit()">Close</button>
        }
      </ng-container>
    </qt-modal>
  `,
})
export class ExportKeysDialog {
  readonly keyCount = input.required<number>();
  readonly closed = output<void>();

  protected readonly id = `qt-export-keys-${++nextDialogId}`;
  protected readonly state = signal<ExportState>(INITIAL_EXPORT_STATE);
  /** A passphrase is typed and not yet used. */
  protected readonly typed = computed(() => {
    const { step, passphrase, passphraseConfirm } = this.state();
    return step === 'passphrase' && (passphrase !== '' || passphraseConfirm !== '');
  });
  protected readonly passphraseError = computed(() => exportPassphraseError(this.state()));
  protected readonly valid = computed(() => exportPassphraseIsValid(this.state()));

  protected patch(change: Partial<ExportState>): void {
    this.state.update((state) => ({ ...state, ...change }));
  }

  protected reset(): void {
    this.state.set(INITIAL_EXPORT_STATE);
  }

  protected async runExport(): Promise<void> {
    if (!this.valid()) return;
    const { passphrase } = this.state();
    this.patch({ step: 'exporting', exporting: true, error: null });
    try {
      const file = await apiFetch<ExportFile>('/api/v1/api-keys?action=export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      });
      const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
      await triggerDownload(blob, `quilltap-api-keys-${new Date().toISOString().split('T')[0]}.json`);
      this.patch({ step: 'complete', exporting: false });
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to export API keys');
      console.error('Failed to export API keys', { context: 'ExportKeysDialog', error: message });
      this.patch({ step: 'error', exporting: false, error: message });
    }
  }
}
