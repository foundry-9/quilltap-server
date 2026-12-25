import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';

import type { ExportEntityType } from '@/lib/export/types';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { EXPORT_STEPS, EXPORT_STEPS_WITH_OPTIONS, supportsMemories, type ExportState } from '@/lib/ui/import-export/types';

import { dialogState } from '../../ui/dialog-state';
import { Spinner } from '../../ui/spinner';
import { WizardModal, wizardStep, type WizardPrimaryAction } from '../../ui/wizard-modal';
import { downloadExport, fetchExportEntities, fetchVaultPreview } from './data-requests';
import { ExportOptionsStep } from './export-options-step';
import { ExportSelectStep } from './export-select-step';
import { ExportTypeStep } from './export-type-step';
import { WizardOutcome } from './wizard-outcome';

/** The wizard's state; the memory count is summed from the choice, not kept. */
type State = Omit<ExportState, 'memoryCount'> & {
  /** Why the list of things to export could not be loaded; it stands until the list is asked for again. */
  listError: string | null;
};

const INITIAL_STATE: State = {
  step: 'type',
  entityType: null,
  scope: 'all',
  selectedIds: [],
  availableEntities: [],
  loadingEntities: false,
  listError: null,
  includeMemories: false,
  vaultPreview: null,
  exporting: false,
  error: null,
};

/**
 * The export wizard: what kind, which of it, with its memories or without, and
 * a `.qtap` file to save. A finished export closes the dialog: the download is
 * the confirmation.
 */
@Component({
  selector: 'qt-export-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ExportOptionsStep, ExportSelectStep, ExportTypeStep, Spinner, WizardModal, WizardOutcome],
  host: { class: 'contents' },
  template: `
    <qt-wizard-modal
      [open]="open()"
      title="Export Data"
      [step]="step()"
      [busy]="state().exporting"
      [dirty]="false"
      [showBack]="true"
      [backDisabled]="state().step === 'type'"
      [hideActions]="state().step === 'exporting'"
      [primary]="primary()"
      (primaryClicked)="forward()"
      (back)="back()"
      (closed)="close()"
    >
      @switch (state().step) {
        @case ('type') {
          <qt-export-type-step [entityType]="state().entityType" (entityTypeChange)="setEntityType($event)" />
        }
        @case ('select') {
          <qt-export-select-step
            [scope]="state().scope"
            [selectedIds]="state().selectedIds"
            [entities]="state().availableEntities"
            [loading]="state().loadingEntities"
            [error]="state().listError"
            [query]="searchQuery()"
            (scopeChange)="setScope($event)"
            (toggled)="toggle($event)"
            (queryChange)="searchQuery.set($event)"
          />
        }
        @case ('options') {
          <qt-export-options-step
            [includeMemories]="state().includeMemories"
            [memoryCount]="memoryCount()"
            [vaults]="state().vaultPreview"
            (includeMemoriesChange)="dialog.setField('includeMemories', $event)"
          />
        }
        @case ('exporting') {
          <div class="flex flex-col items-center justify-center py-12">
            <qt-spinner svgClass="w-6 h-6" />
            <p class="mt-4 qt-text font-medium">Creating export...</p>
          </div>
        }
        @case ('error') {
          <qt-data-wizard-outcome title="Export Failed" [failed]="true" [error]="state().error" />
        }
      }
    </qt-wizard-modal>
  `,
})
export class ExportDialog {
  readonly open = input.required<boolean>();
  readonly closed = output<void>();

  private readonly destroyRef = inject(DestroyRef);
  /** The newest list and vault questions; an answer to an older one, or to a dialog since closed, is dropped. */
  private listAsked = 0;
  private vaultsAsked = 0;

  protected readonly dialog = dialogState<State>({
    isOpen: () => this.open(),
    initialState: INITIAL_STATE,
    onReset: () => {
      this.listAsked++;
      this.vaultsAsked++;
    },
  });
  protected readonly state = this.dialog.state;
  protected readonly searchQuery = signal('');

  // A failed export counts as the exporting step it failed at.
  protected readonly step = computed(() => {
    const { entityType, step } = this.state();
    const order = supportsMemories(entityType) ? EXPORT_STEPS_WITH_OPTIONS : EXPORT_STEPS;
    return wizardStep(order, step === 'error' ? 'exporting' : step);
  });

  protected readonly memoryCount = computed(() => {
    const { availableEntities, scope, selectedIds } = this.state();
    return availableEntities
      .filter((entity) => scope === 'all' || selectedIds.includes(entity.id))
      .reduce((sum, entity) => sum + (entity.memoryCount || 0), 0);
  });

  /** Whether the forward action of this step makes the export: the last step before it, whichever that is. */
  private readonly atExport = computed(() => {
    const { entityType, step } = this.state();
    return step === 'options' || (step === 'select' && entityType !== null && !supportsMemories(entityType));
  });

  protected readonly primary = computed<WizardPrimaryAction | null>(() => {
    const { entityType, scope, selectedIds, step } = this.state();
    // A failed export goes no further: Back returns to the choice.
    if (step === 'error') return null;
    const nothingSelected = step === 'select' && scope === 'selected' && selectedIds.length === 0;
    return this.atExport()
      ? { label: 'Export', disabled: nothingSelected }
      : { label: 'Next', disabled: (step === 'type' && !entityType) || nothingSelected };
  });

  // ---- choosing -----------------------------------------------------------

  protected setEntityType(entityType: ExportEntityType): void {
    this.dialog.setFields({ entityType, scope: 'all', selectedIds: [], error: null });
  }

  protected setScope(scope: 'all' | 'selected'): void {
    this.dialog.setFields(scope === 'all' ? { scope, selectedIds: [] } : { scope });
  }

  protected toggle(id: string): void {
    const { selectedIds } = this.state();
    this.dialog.setField('selectedIds', selectedIds.includes(id) ? selectedIds.filter((one) => one !== id) : [...selectedIds, id]);
  }

  // ---- moving -------------------------------------------------------------

  protected forward(): void {
    const { entityType, scope, selectedIds, step } = this.state();
    if (this.atExport()) {
      void this.makeExport();
    } else if (step === 'type' && entityType) {
      this.dialog.setField('step', 'select');
      void this.loadEntities(entityType);
    } else if (step === 'select' && !(scope === 'selected' && selectedIds.length === 0)) {
      this.dialog.setField('step', 'options');
      // Characters carry their vaults, which can dwarf the rest of the bundle:
      // say what that costs once the selection is known.
      if (entityType === 'characters') void this.loadVaults(scope, selectedIds);
    }
  }

  protected back(): void {
    const { entityType, step } = this.state();
    if (step === 'select') this.dialog.setFields({ step: 'type', error: null });
    else if (step === 'options') this.dialog.setFields({ step: 'select', error: null });
    else if (step === 'error') this.dialog.setFields({ step: supportsMemories(entityType) ? 'options' : 'select', error: null });
  }

  protected close(): void {
    if (this.state().exporting) return;
    this.searchQuery.set('');
    this.dialog.reset();
    this.closed.emit();
  }

  // ---- asking the server --------------------------------------------------

  private async loadEntities(type: ExportEntityType): Promise<void> {
    const asked = ++this.listAsked;
    this.dialog.setFields({ availableEntities: [], loadingEntities: true, listError: null });
    try {
      const { entities } = await fetchExportEntities(type);
      if (asked === this.listAsked) this.dialog.setFields({ availableEntities: entities ?? [], loadingEntities: false });
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to load entities');
      console.error('Failed to load entities', { context: 'export-dialog', error: message });
      if (asked === this.listAsked) this.dialog.setFields({ loadingEntities: false, listError: message });
    }
  }

  private async loadVaults(scope: 'all' | 'selected', selectedIds: readonly string[]): Promise<void> {
    const asked = ++this.vaultsAsked;
    this.dialog.setField('vaultPreview', null);
    const vaults = await fetchVaultPreview(scope, selectedIds);
    if (asked === this.vaultsAsked) this.dialog.setField('vaultPreview', vaults);
  }

  private async makeExport(): Promise<void> {
    const { entityType, exporting, includeMemories, scope, selectedIds } = this.state();
    if (!entityType || exporting || (scope === 'selected' && selectedIds.length === 0)) return;
    this.dialog.setFields({ step: 'exporting', exporting: true, error: null });
    try {
      await downloadExport({ type: entityType, scope, selectedIds, includeMemories });
      this.dialog.setFields({ step: 'complete', exporting: false });
      // Its tab may have been closed while the file was made.
      if (!this.destroyRef.destroyed) this.closed.emit();
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to create export');
      console.error('Failed to export', { context: 'export-dialog', error: message });
      this.dialog.setFields({ step: 'error', exporting: false, error: message });
    }
  }
}
