import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, output, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import {
  DUPLICATE_OPTIONS,
  INITIAL_IMPORT_STATE,
  importStepTitle,
  type ExportFile,
  type ImportResult,
  type ImportState,
  type PreviewResponse,
} from '@/lib/ui/api-keys';
import { errorSentence } from '@/lib/api/contract/errors';

import { injectInvalidateProfileLists } from '../../../data/profiles';
import { Autofocus } from '../../../ui/autofocus';
import { ErrorAlert } from '../../../ui/error-alert';
import { FormActions } from '../../../ui/form-actions';
import { Modal, ModalFooter } from '../../../ui/modal';
import { injectAnnounceAssociations } from '../auto-associate';
import { ImportKeysPreview } from './import-keys-preview';

/** How long a finished import stays on screen before the dialog closes itself. */
const CLOSE_AFTER_MS = 1500;
const JSON_POST = { method: 'POST', headers: { 'Content-Type': 'application/json' } } as const;

let nextDialogId = 0;

/**
 * Imports API keys from an export file, in steps: choose the file, give its
 * passphrase, review the keys and choose what becomes of duplicates, import. It
 * refreshes the key list itself and announces the profiles the server linked.
 * The caller mounts it per opening.
 *
 * The file is sent to the server as it was read; the keys it holds are
 * decrypted there, and only their labels and masked previews come back.
 */
@Component({
  selector: 'qt-import-keys-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, ErrorAlert, FormActions, ImportKeysPreview, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    @let now = state();
    <qt-modal
      [title]="title()"
      [busy]="now.step === 'importing'"
      maxWidth="lg"
      dialogClass="!max-h-[80cqh]"
      [dirty]="typed()"
      (closed)="closed.emit()"
    >
      @if (now.error) {
        <qt-error-alert [message]="now.error" rootClass="mb-4" />
      }

      @switch (now.step) {
        @case ('file') {
          <div class="space-y-4">
            <p class="qt-text-primary">Select a Quilltap API keys export file to import.</p>

            <div class="border-2 border-dashed qt-border-default rounded-lg p-8 text-center">
              <input #file type="file" accept=".json" class="hidden" [id]="id + '-file'" (change)="read(file)" />
              <label [attr.for]="id + '-file'" class="cursor-pointer">
                <div class="text-4xl mb-2">📁</div>
                <p class="qt-text-primary font-medium mb-1">Click to select file</p>
                <p class="qt-text-xs">Accepts .json export files</p>
              </label>
            </div>
          </div>
        }
        @case ('passphrase') {
          <div class="space-y-4">
            <p class="qt-text-primary">Enter the passphrase used to encrypt this export file.</p>

            @if (now.selectedFile; as chosen) {
              <div class="p-3 rounded-lg qt-bg-surface-alt">
                <p class="qt-text-small"><strong>File:</strong> {{ chosen.name }}</p>
                @if (fileLine(); as line) {
                  <p class="qt-text-xs mt-1">{{ line }}</p>
                }
              </div>
            }

            <div>
              <label [attr.for]="id + '-passphrase'" class="block qt-text-label mb-2">Passphrase *</label>
              <input
                #passphrase
                type="password"
                class="qt-input"
                placeholder="Enter the export passphrase"
                qtAutofocus
                [id]="id + '-passphrase'"
                [value]="now.passphrase"
                (input)="patch({ passphrase: passphrase.value, error: null })"
                (keydown.enter)="verify()"
              />
            </div>
          </div>
        }
        @case ('preview') {
          <qt-import-keys-preview [keys]="now.keyPreviews" [signatureValid]="now.signatureValid" />

          @if (now.duplicateCount > 0) {
            <div class="mt-6 pt-4 border-t qt-border-default">
              <p class="qt-text-label mb-3">How should duplicates be handled?</p>
              <div class="space-y-2">
                @for (option of duplicateOptions; track option.value) {
                  <label
                    class="flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors"
                    [class]="
                      now.duplicateHandling === option.value
                        ? 'qt-border-primary qt-bg-primary/5'
                        : 'qt-border-default hover:qt-bg-surface-alt'
                    "
                  >
                    <input
                      type="radio"
                      class="mt-0.5"
                      [name]="id + '-duplicates'"
                      [value]="option.value"
                      [checked]="now.duplicateHandling === option.value"
                      (change)="patch({ duplicateHandling: option.value })"
                    />
                    <div>
                      <p class="qt-text-primary font-medium">{{ option.label }}</p>
                      <p class="qt-text-xs">{{ option.description }}</p>
                    </div>
                  </label>
                }
              </div>
            </div>
          }
        }
        @case ('importing') {
          <div class="flex flex-col items-center justify-center py-8">
            <div class="animate-spin rounded-full h-8 w-8 border-b-2 qt-border-primary mb-4"></div>
            <p class="qt-text-primary">Importing API keys...</p>
          </div>
        }
        @case ('complete') {
          <div class="text-center py-8">
            <div class="text-4xl mb-4">✓</div>
            <p class="qt-text-primary font-medium mb-4">Import completed successfully!</p>
            <div class="space-y-1 qt-text-small">
              @for (line of resultLines(); track line.tone) {
                <p [class]="line.tone">{{ line.text }}</p>
              }
            </div>
          </div>
        }
        @case ('error') {
          <div class="text-center py-8">
            <p class="qt-text-primary mb-4">Import failed. Please try again.</p>
            <button type="button" class="qt-button-secondary" (click)="reset()">Try Again</button>
          </div>
        }
      }

      <ng-container qtModalFooter>
        @switch (now.step) {
          @case ('file') {
            <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
          }
          @case ('passphrase') {
            <qt-form-actions
              cancelLabel="Back"
              submitLabel="Verify"
              [disabled]="!now.passphrase"
              (cancelled)="back()"
              (submitted)="verify()"
            />
          }
          @case ('preview') {
            <qt-form-actions
              cancelLabel="Back"
              [submitLabel]="'Import ' + now.keyPreviews.length + ' Key' + (now.keyPreviews.length !== 1 ? 's' : '')"
              (cancelled)="back()"
              (submitted)="runImport()"
            />
          }
          @case ('complete') {
            <button type="button" class="qt-button-primary" (click)="closed.emit()">Close</button>
          }
          @case ('error') {
            <button type="button" class="qt-button-primary" (click)="closed.emit()">Close</button>
          }
        }
      </ng-container>
    </qt-modal>
  `,
})
export class ImportKeysDialog {
  readonly closed = output<void>();

  protected readonly id = `qt-import-keys-${++nextDialogId}`;
  protected readonly duplicateOptions = DUPLICATE_OPTIONS;
  protected readonly state = signal<ImportState>(INITIAL_IMPORT_STATE);
  /** A passphrase is typed, and the keys it opens are not yet imported. */
  protected readonly typed = computed(() => {
    const { step, passphrase } = this.state();
    return (step === 'passphrase' || step === 'preview') && passphrase !== '';
  });
  protected readonly title = computed(() => importStepTitle(this.state().step));

  protected readonly fileLine = computed(() => {
    const file = this.state().fileData;
    if (!file) return null;
    return `Exported: ${new Date(file.exportedAt).toLocaleString()} • ${file.keyCount} key${file.keyCount !== 1 ? 's' : ''}`;
  });
  protected readonly resultLines = computed(() => {
    const result = this.state().importResult;
    if (!result) return [];
    const keys = (count: number, what: string) => `${count} key${count !== 1 ? 's' : ''} ${what}`;
    const errors = result.errors.length;
    return [
      { count: result.imported, tone: 'qt-text-success', text: keys(result.imported, 'imported') },
      { count: result.replaced, tone: 'qt-text-info', text: keys(result.replaced, 'replaced') },
      { count: result.skipped, tone: 'qt-text-secondary', text: keys(result.skipped, 'skipped') },
      { count: errors, tone: 'qt-text-destructive', text: `${errors} error${errors !== 1 ? 's' : ''}` },
    ].filter((line) => line.count > 0);
  });

  private readonly announce = injectAnnounceAssociations();
  private readonly invalidate = injectInvalidateProfileLists();
  private closing: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.closing));
  }

  protected patch(change: Partial<ImportState>): void {
    this.state.update((state) => ({ ...state, ...change }));
  }

  protected reset(): void {
    this.state.set(INITIAL_IMPORT_STATE);
  }

  protected back(): void {
    if (this.state().step === 'passphrase') this.patch({ step: 'file', passphrase: '', error: null });
    else this.patch({ step: 'passphrase', error: null });
  }

  protected async read(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text()) as ExportFile;
      if (data.format !== 'quilltap-apikeys') {
        throw new Error('Invalid file format. Please select a Quilltap API keys export file.');
      }
      this.patch({ step: 'passphrase', selectedFile: file, fileData: data, error: null });
    } catch (error) {
      const message = getErrorMessage(error);
      console.error('Failed to parse import file', { context: 'ImportKeysDialog', error: message });
      this.patch({
        error: message.includes('Invalid file format')
          ? message
          : 'Invalid file. Please select a valid Quilltap API keys export file.',
      });
    }
  }

  protected async verify(): Promise<void> {
    const { fileData: file, passphrase } = this.state();
    if (!file || !passphrase) return;
    this.patch({ error: null });
    try {
      const preview = await apiFetch<PreviewResponse>('/api/v1/api-keys?action=import-preview', {
        ...JSON_POST,
        body: JSON.stringify({ file, passphrase }),
      });
      if (!preview.valid) throw new Error(errorSentence(preview) || 'Invalid passphrase or corrupted file');
      this.patch({
        step: 'preview',
        keyPreviews: preview.keys,
        signatureValid: preview.signatureValid,
        duplicateCount: preview.duplicateCount,
      });
    } catch (error) {
      const message = apiErrorMessage(error, 'Invalid passphrase or corrupted file');
      console.error('Failed to verify import', { context: 'ImportKeysDialog', error: message });
      this.patch({ error: message });
    }
  }

  protected async runImport(): Promise<void> {
    const { fileData: file, passphrase, duplicateHandling } = this.state();
    if (!file || !passphrase) return;
    this.patch({ step: 'importing', importing: true, error: null });
    try {
      const importResult = await apiFetch<ImportResult>('/api/v1/api-keys?action=import', {
        ...JSON_POST,
        body: JSON.stringify({ file, passphrase, duplicateHandling }),
      });
      this.patch({ step: 'complete', importing: false, importResult });
      void this.invalidate('apiKeys');
      this.announce(importResult.associations);
      this.closing = setTimeout(() => this.closed.emit(), CLOSE_AFTER_MS);
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to import API keys');
      console.error('Failed to import API keys', { context: 'ImportKeysDialog', error: message });
      this.patch({ step: 'error', importing: false, error: message });
    }
  }
}
