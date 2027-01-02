import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { INITIAL_RESTORE_STATE, RESTORE_STEPS, type RestoreMode, type RestoreState } from '@/lib/ui/restore/types';

import { PageNavigator } from '../../startup/page-navigator';
import { dialogState } from '../../ui/dialog-state';
import { ToastService } from '../../ui/toast.service';
import { WizardModal, wizardStep, type WizardPrimaryAction } from '../../ui/wizard-modal';
import { previewUploadedBackup, restoreUploadedBackup, uploadBackupFile } from './data-requests';
import { RestoreFileStep } from './restore-file-step';
import { RestoreModeStep } from './restore-mode-step';
import { RestoreProgress } from './restore-progress';

/**
 * The restore wizard: choose a backup, see what it holds, choose how it comes
 * back, restore it.
 *
 * The replace mode deletes everything the instance holds, so:
 *
 * - the restore is sent only by a press of the Start Restore button itself
 *   (the wizard's `guarded` action), never by the press that led to it;
 * - replacing needs its box ticked, and choosing the mode or a file again
 *   unticks it: what was agreed to for one backup is not agreed to for another;
 * - replacing with a backup that says it is missing parts needs a second box
 *   ticked, by the same rule: those parts would be deleted and not come back;
 * - replacing with a backup from a newer Quilltap cannot be chosen: the server
 *   refuses it, and the dialog says so before anything is agreed to;
 * - what is restored is the upload whose contents were shown. A file chosen
 *   while one is being sent is not taken, and an answer that arrives after the
 *   dialog was closed is dropped, so neither can put another backup there.
 *
 * After a restore everything on screen, in every tab, is out of date, so the
 * page is loaded again: once the summary is closed, whichever way (#333), or
 * at once if this dialog went first (its tab was closed).
 */
@Component({
  selector: 'qt-restore-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RestoreFileStep, RestoreModeStep, RestoreProgress, WizardModal],
  host: { class: 'contents' },
  template: `
    <qt-wizard-modal
      [open]="open()"
      title="Restore Backup"
      [step]="step()"
      [busy]="state().restoring || state().uploading"
      [dirty]="false"
      [done]="state().step === 'progress' && !!state().restoreSummary"
      [handleDone]="true"
      [showBack]="true"
      [backDisabled]="state().step === 'source'"
      [hideActions]="state().step === 'progress'"
      [primary]="primary()"
      (primaryClicked)="forward($event)"
      (back)="back()"
      (closed)="close()"
      (finished)="finish()"
    >
      @switch (state().step) {
        @case ('source') {
          <qt-restore-file-step [selectedFile]="state().selectedFile" [error]="state().error" (chosen)="selectFile($event)" />
        }
        @case ('preview') {
          <qt-restore-progress [preview]="state().preview" />
        }
        @case ('mode') {
          <qt-restore-mode-step
            [mode]="state().restoreMode"
            [confirmed]="state().confirmReplace"
            [missing]="missing()"
            [missingAccepted]="state().confirmMissing"
            [keepBundles]="state().keepArchiveBundles"
            [newerVersion]="newerVersion()"
            [error]="state().error"
            (modeChange)="setMode($event)"
            (confirmedChange)="dialog.setField('confirmReplace', $event)"
            (missingAcceptedChange)="dialog.setField('confirmMissing', $event)"
            (keepBundlesChange)="dialog.setField('keepArchiveBundles', $event)"
          />
        }
        @case ('progress') {
          <qt-restore-progress [restoring]="state().restoring" [summary]="state().restoreSummary" />
        }
      }
    </qt-wizard-modal>
  `,
})
export class RestoreDialog {
  readonly open = input.required<boolean>();
  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);
  private readonly page = inject(PageNavigator);
  private readonly destroyRef = inject(DestroyRef);
  /** Counts resets: an answer to a dialog since closed is not this dialog's. */
  private session = 0;
  /** A restore succeeded and the page has not been loaded again yet. */
  private outOfDate = false;

  protected readonly dialog = dialogState<RestoreState>({
    isOpen: () => this.open(),
    initialState: INITIAL_RESTORE_STATE,
    onReset: () => this.session++,
  });
  protected readonly state = this.dialog.state;
  protected readonly step = computed(() => wizardStep(RESTORE_STEPS, this.state().step));

  /** The parts the backup says it could not read. */
  protected readonly missing = computed(() => this.state().preview?.unread ?? []);
  /** The version that made the backup, when it is newer than this one. */
  protected readonly newerVersion = computed(() => this.state().preview?.newerVersion ?? null);
  /** Whether everything the chosen mode asks to be agreed to has been. */
  private readonly agreed = computed(() => {
    const { restoreMode, confirmReplace, confirmMissing } = this.state();
    return restoreMode !== 'replace' || (!this.newerVersion() && confirmReplace && (confirmMissing || this.missing().length === 0));
  });

  protected readonly primary = computed<WizardPrimaryAction>(() => {
    const state = this.state();
    if (state.step === 'mode') {
      return {
        label: 'Start Restore',
        disabled: state.restoring || !this.agreed(),
        guarded: true,
      };
    }
    if (state.uploading) return { label: `Uploading... ${state.uploadProgress}%`, disabled: true, spinner: 'w-4 h-4' };
    if (state.loadingPreview) return { label: 'Analyzing...', disabled: true, spinner: 'w-4 h-4' };
    return { label: 'Next', disabled: state.step === 'source' && !state.selectedFile };
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.session++;
      this.reloadIfOutOfDate();
    });
  }

  // ---- choosing -----------------------------------------------------------

  /** Only a .zip backup can be restored; anything else is refused with a message. */
  protected selectFile(file: File | null): void {
    if (this.state().uploading || this.state().loadingPreview) return;
    const refused = file !== null && !file.name.toLowerCase().endsWith('.zip');
    this.dialog.setFields({
      selectedFile: refused ? null : file,
      error: refused ? `"${file.name}" is not a .zip backup file` : null,
      uploadId: null,
      uploadProgress: 0,
      restoreMode: INITIAL_RESTORE_STATE.restoreMode,
      confirmReplace: INITIAL_RESTORE_STATE.confirmReplace,
      confirmMissing: INITIAL_RESTORE_STATE.confirmMissing,
      keepArchiveBundles: INITIAL_RESTORE_STATE.keepArchiveBundles,
    });
  }

  protected setMode(restoreMode: RestoreMode): void {
    this.dialog.setFields({ restoreMode, confirmReplace: false, confirmMissing: false });
  }

  // ---- moving -------------------------------------------------------------

  /** Answers for the button as it was drawn: a press of Next is never a press of Start Restore. */
  protected forward(action: WizardPrimaryAction): void {
    if (action.guarded) void this.startRestore();
    else if (this.state().step === 'source') void this.uploadAndPreview();
    else if (this.state().step === 'preview') this.dialog.setField('step', 'mode');
  }

  protected back(): void {
    const { step } = this.state();
    if (step === 'preview') this.dialog.setFields({ step: 'source', preview: null });
    else if (step === 'mode') this.dialog.setField('step', 'preview');
  }

  protected close(): void {
    const { restoring, uploading, restoreSummary } = this.state();
    if (restoring || uploading) return;
    if (restoreSummary) {
      this.finish();
      return;
    }
    this.dialog.reset();
    this.closed.emit();
  }

  protected finish(): void {
    this.dialog.reset();
    this.reloadIfOutOfDate();
    this.closed.emit();
  }

  private reloadIfOutOfDate(): void {
    if (!this.outOfDate) return;
    this.outOfDate = false;
    this.page.reload();
  }

  // ---- asking the server --------------------------------------------------

  private async uploadAndPreview(): Promise<void> {
    const { selectedFile, uploading, loadingPreview } = this.state();
    if (!selectedFile || uploading || loadingPreview) return;
    const session = this.session;
    const mine = () => session === this.session;

    this.dialog.setFields({ uploading: true, uploadProgress: 0, error: null });
    let refusal = 'Failed to upload backup';
    try {
      const uploadId = await uploadBackupFile(selectedFile, (percent) => {
        if (mine()) this.dialog.setField('uploadProgress', percent);
      });
      if (mine()) this.dialog.setFields({ uploading: false, uploadId, loadingPreview: true });
      refusal = 'Failed to preview backup';
      const preview = await previewUploadedBackup(uploadId);
      if (mine()) this.dialog.setFields({ preview, step: 'preview', uploadId });
    } catch (error) {
      // Nobody is waiting on a backup whose dialog was closed.
      if (!mine()) return;
      const message = apiErrorMessage(error, refusal);
      this.dialog.setFields({ error: message, uploading: false });
      console.error('Failed to upload/preview backup', { error: message });
      this.toasts.error(message);
    } finally {
      if (mine()) this.dialog.setField('loadingPreview', false);
    }
  }

  private async startRestore(): Promise<void> {
    const { step, uploadId, restoring, restoreMode, confirmMissing, keepArchiveBundles } = this.state();
    if (step !== 'mode' || restoring || !uploadId) return;
    if (!this.agreed()) return;
    const acceptMissing = restoreMode === 'replace' && this.missing().length > 0 && confirmMissing;
    const session = this.session;
    const mine = () => session === this.session;

    this.dialog.setFields({ restoring: true, error: null, step: 'progress' });
    try {
      const restoreSummary = await restoreUploadedBackup(uploadId, restoreMode, keepArchiveBundles, acceptMissing);
      this.outOfDate = true;
      if (mine()) this.dialog.setField('restoreSummary', restoreSummary);
      this.toasts.success('Backup restored successfully');
      if (this.destroyRef.destroyed) this.reloadIfOutOfDate();
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to restore backup');
      if (mine()) this.dialog.setFields({ error: message, step: 'mode' });
      console.error('Restore failed', { error: message });
      this.toasts.error(message);
    } finally {
      if (mine()) this.dialog.setField('restoring', false);
    }
  }
}
