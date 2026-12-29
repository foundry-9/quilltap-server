import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { previewHasMemories, selectAllInPreview } from '@/lib/ui/import-export/preview';
import { parseExportFile } from '@/lib/ui/import-export/read-export-file';
import { IMPORT_STEPS, type ImportState } from '@/lib/ui/import-export/types';

import { ThemeService } from '../../theme/theme.service';
import { dialogState } from '../../ui/dialog-state';
import { WizardModal, wizardStep, type WizardPrimaryAction } from '../../ui/wizard-modal';
import { importFile, previewImportFile } from './data-requests';
import { ImportCompleteStep } from './import-complete-step';
import { ImportFileStep } from './import-file-step';
import { ImportOptionsStep } from './import-options-step';
import { ImportPreviewStep } from './import-preview-step';
import { WizardOutcome } from './wizard-outcome';

const INITIAL_STATE: ImportState = {
  step: 'file',
  selectedFile: null,
  exportData: null,
  preview: null,
  loadingPreview: false,
  conflictStrategy: 'skip',
  importMemories: false,
  selectedEntityIds: {},
  importing: false,
  importResult: null,
  error: null,
};

/**
 * The import wizard: choose a `.qtap` file, tick what to bring in, say what
 * happens to what is here already, import it.
 *
 * An import can overwrite, so it is sent only by a press of the Import button
 * itself (the wizard's `guarded` action), and only for the file whose contents
 * were shown: an answer about another file is dropped, and a file whose
 * contents could not be shown goes no further (to the server, an empty choice
 * means everything in the file). The server answers an import it refused, or
 * that stopped partway, as a result too: that is a failure, and says so.
 *
 * However an import ends, everything the app has read is read again: a settings
 * card sends only the fields it changed, but it would still show the values
 * from before the import, and a list saved whole (the Taboo phrases) would
 * still write them back over what was brought in (#899). The theme and the
 * colour mode are not in the query cache, so `ThemeService` reads its own
 * preference again (#1063).
 */
@Component({
  selector: 'qt-import-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImportCompleteStep, ImportFileStep, ImportOptionsStep, ImportPreviewStep, WizardModal, WizardOutcome],
  host: { class: 'contents' },
  template: `
    <qt-wizard-modal
      [open]="open()"
      title="Import Data"
      [step]="step()"
      [busy]="state().importing"
      [dirty]="false"
      [done]="state().step === 'complete'"
      [showBack]="true"
      [backDisabled]="state().step === 'file'"
      [primary]="primary()"
      (primaryClicked)="forward($event)"
      (back)="back()"
      (closed)="close()"
    >
      @switch (state().step) {
        @case ('file') {
          <qt-import-file-step [selectedFile]="state().selectedFile" [error]="state().error" (chosen)="chooseFile($event)" />
        }
        @case ('preview') {
          <qt-import-preview-step
            [loading]="state().loadingPreview"
            [preview]="state().preview"
            [error]="state().error"
            [selectedIds]="state().selectedEntityIds"
            (toggled)="toggle($event.kind, $event.id)"
          />
        }
        @case ('options') {
          <qt-import-options-step
            [strategy]="state().conflictStrategy"
            [importMemories]="state().importMemories"
            [hasMemories]="hasMemories()"
            (strategyChange)="dialog.setField('conflictStrategy', $event)"
            (importMemoriesChange)="dialog.setField('importMemories', $event)"
          />
        }
        @case ('complete') {
          @if (state().importResult; as result) {
            <qt-import-complete-step [result]="result" />
          }
        }
        @case ('error') {
          @if (state().importResult; as result) {
            <qt-import-complete-step [result]="result" />
          } @else {
            <qt-data-wizard-outcome title="Import Failed" [failed]="true" [error]="state().error" />
          }
        }
      }
    </qt-wizard-modal>
  `,
})
export class ImportDialog {
  readonly open = input.required<boolean>();
  readonly closed = output<void>();

  private readonly queryClient = inject(QueryClient);
  private readonly theme = inject(ThemeService);

  /** The newest file read and the newest preview asked for; an answer to an older one is dropped. */
  private fileRead = 0;
  private previewAsked = 0;

  protected readonly dialog = dialogState<ImportState>({
    isOpen: () => this.open(),
    initialState: INITIAL_STATE,
    onReset: () => {
      this.fileRead++;
      this.previewAsked++;
    },
  });
  protected readonly state = this.dialog.state;
  protected readonly step = computed(() => {
    const { step } = this.state();
    return wizardStep(IMPORT_STEPS, step === 'error' ? 'importing' : step);
  });
  protected readonly hasMemories = computed(() => previewHasMemories(this.state().preview));

  protected readonly primary = computed<WizardPrimaryAction | null>(() => {
    const { exportData, importing, loadingPreview, preview, step } = this.state();
    if (step === 'options') {
      return importing
        ? { label: 'Importing...', disabled: true, spinner: 'w-6 h-6', guarded: true }
        : { label: 'Import', guarded: true };
    }
    // A failed or finished import goes no further: a failure goes Back to the options.
    if (step === 'error' || step === 'complete') return null;
    if (loadingPreview) return { label: 'Loading...', disabled: true, spinner: 'w-6 h-6' };
    return { label: 'Next', disabled: (step === 'file' && !exportData) || (step === 'preview' && !preview) };
  });

  // ---- choosing -----------------------------------------------------------

  protected async chooseFile(file: File): Promise<void> {
    const read = ++this.fileRead;
    try {
      const exportData = await parseExportFile(file);
      if (read === this.fileRead) this.dialog.setFields({ selectedFile: file, exportData, error: null });
    } catch (error) {
      const message = getErrorMessage(error);
      console.error('Failed to parse import file', { context: 'import-dialog', error: message });
      if (read === this.fileRead) this.dialog.setField('error', `"${file.name}" was turned away at the door. ${message}`);
    }
  }

  protected toggle(kind: string, id: string): void {
    const { selectedEntityIds } = this.state();
    const chosen = selectedEntityIds[kind] ?? [];
    this.dialog.setField('selectedEntityIds', {
      ...selectedEntityIds,
      [kind]: chosen.includes(id) ? chosen.filter((one) => one !== id) : [...chosen, id],
    });
  }

  // ---- moving -------------------------------------------------------------

  /** Answers for the button as it was drawn: a press of Next is never a press of Import. */
  protected forward(action: WizardPrimaryAction): void {
    const { exportData, preview, selectedFile, step } = this.state();
    if (action.guarded) {
      void this.runImport();
    } else if (step === 'file' && exportData && selectedFile) {
      // A file still being read is not the one shown; it is too late for it.
      this.fileRead++;
      this.dialog.setField('step', 'preview');
      void this.loadPreview(selectedFile);
    } else if (step === 'preview' && preview) {
      this.dialog.setField('step', 'options');
    }
  }

  protected back(): void {
    const { step } = this.state();
    if (step === 'preview') this.dialog.setFields({ step: 'file', error: null });
    else if (step === 'options') this.dialog.setFields({ step: 'preview', error: null });
    else if (step === 'error') this.dialog.setFields({ step: 'options', error: null });
  }

  protected close(): void {
    if (this.state().importing) return;
    this.dialog.reset();
    this.closed.emit();
  }

  // ---- asking the server --------------------------------------------------

  private async loadPreview(file: File): Promise<void> {
    const asked = ++this.previewAsked;
    this.dialog.setFields({ loadingPreview: true, preview: null, selectedEntityIds: {}, error: null });
    try {
      const preview = await previewImportFile(file);
      if (asked !== this.previewAsked) return;
      this.dialog.setFields({
        preview,
        loadingPreview: false,
        // Everything starts ticked, so "N of N" says what an untouched import
        // brings in; unticking is what the server honours (#267).
        selectedEntityIds: selectAllInPreview(preview),
        ...(previewHasMemories(preview) && { importMemories: true }),
      });
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to load preview');
      console.error('Failed to load preview', { context: 'import-dialog', error: message });
      if (asked === this.previewAsked) this.dialog.setFields({ loadingPreview: false, error: message });
    }
  }

  private async runImport(): Promise<void> {
    const { conflictStrategy, importMemories, importing, preview, selectedEntityIds, selectedFile, step } = this.state();
    if (step !== 'options' || importing || !selectedFile || !preview) return;
    this.dialog.setFields({ importing: true, importResult: null, error: null });
    try {
      const importResult = await importFile(selectedFile, { selectedIds: selectedEntityIds, conflictStrategy, importMemories });
      this.dialog.setFields({ step: importResult.success === false ? 'error' : 'complete', importing: false, importResult });
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to import data');
      console.error('Failed to import data', { context: 'import-dialog', error: message });
      this.dialog.setFields({ step: 'error', importing: false, error: message });
    } finally {
      // No key: an import can write any kind of thing. A failed one counts too,
      // since it may have written before it stopped or its answer was lost. Not
      // awaited: a slow read must not hold the wizard at "Importing...".
      void this.queryClient.invalidateQueries();
      void this.theme.refreshPreference();
    }
  }
}
