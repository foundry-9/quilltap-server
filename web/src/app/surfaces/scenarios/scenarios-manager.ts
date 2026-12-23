import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { shelfSaveTarget, type ScenarioShelf } from '@/lib/ui/scenario/save-scene';
import { HOST_AVATAR } from '@/lib/ui/scenario/scenario-builder';
import type { Scenario, ScenarioEditorInput, ScenarioWriteResult } from '@/lib/ui/scenario/scenario-file';

import { IMAGES_HIDDEN } from '../../ui/avatar';
import { DialogService } from '../../ui/dialog.service';
import { ScenarioBuilderDialog } from './scenario-builder-dialog';
import { ScenarioEditorModal } from './scenario-editor-modal';
import type { ScenarioMutator } from './scenario-mutator';
import { ScenarioRow } from './scenario-row';

/**
 * A scenarios shelf: the list of one `Scenarios/` folder, with everything that
 * is done to it. The port of `ScenariosManager`
 * (`components/scenarios/ScenariosManager.tsx`), drawn by the Scenarios page
 * and by the Scenarios card of a project (L17) and of a group (L10's page).
 *
 * `shelf` says which shelf it is. With one, the Host can be asked to set a
 * scene there: he reads that shelf's stores, and his Save offers every home
 * with this one preselected.
 *
 * @example
 * <qt-scenarios-manager [mutator]="mutator" scopeLabel="group" [shelf]="{ kind: 'group', groupId: groupId() }"
 *   emptyMessage="No scenarios yet." />
 */
@Component({
  selector: 'qt-scenarios-manager',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScenarioBuilderDialog, ScenarioEditorModal, ScenarioRow],
  host: { class: 'block' },
  template: `
    <div class="space-y-3 @container">
      @if (mutator().warnings().length > 0) {
        <div class="qt-alert-warning space-y-1" role="alert">
          @for (warning of mutator().warnings(); track $index) {
            <p class="qt-text-warning">{{ warning }}</p>
          }
        </div>
      }
      @if (actionError(); as message) {
        <div class="qt-alert-error" role="alert">{{ message }}</div>
      }
      @if (mutator().error(); as message) {
        <div class="qt-alert-error" role="alert">{{ message }}</div>
      }

      <div class="flex items-center justify-between gap-3 flex-wrap">
        <label class="flex items-center gap-2 qt-text-small">
          <input
            #archived
            type="checkbox"
            class="qt-checkbox"
            [checked]="mutator().showArchived()"
            (change)="mutator().setShowArchived(archived.checked)"
          />
          Show archived
        </label>
        <div class="flex items-center gap-2 flex-wrap">
          @if (shelf()) {
            <button
              type="button"
              class="qt-button qt-button-secondary qt-button-sm inline-flex items-center gap-1.5"
              (click)="asking.set(true)"
            >
              @if (!imagesHidden()) {
                <img [src]="hostAvatar" alt="" class="h-4 w-4 rounded-full" />
              }
              Ask the Host to set the scene
            </button>
          }
          <button type="button" class="qt-button qt-button-primary qt-button-sm" (click)="openEditor(null)">+ New scenario</button>
        </div>
      </div>

      @if (mutator().loading()) {
        <p class="qt-text-secondary text-sm">Loading scenarios…</p>
      } @else if (mutator().scenarios().length === 0) {
        <p class="qt-text-secondary text-sm">{{ emptyMessage() }}</p>
      } @else {
        <ul class="divide-y qt-border-default">
          @for (scenario of mutator().scenarios(); track scenario.path) {
            <li
              qtScenarioRow
              [scenario]="scenario"
              [scopeLabel]="scopeLabel()"
              (defaultChosen)="setDefault(scenario)"
              (edited)="openEditor(scenario)"
              (renamed)="rename(scenario)"
              (deleted)="remove(scenario)"
              (archiveToggled)="toggleArchived(scenario)"
            ></li>
          }
        </ul>
      }
    </div>

    <!-- Beside the list, not in it, so an open dialog adds no gap to it. -->
    @if (editor(); as open) {
      <qt-scenario-editor-modal
        [scenario]="open.scenario"
        [defaultScopeLabel]="scopeLabel()"
        [save]="save"
        (closed)="editor.set(null)"
      />
    }
    @if (shelf(); as at) {
      @if (asking()) {
        <!-- Loaded when the Host is asked. Wherever a scene was filed, this shelf may have gained a row. -->
        @defer (on immediate) {
          <qt-scenario-builder-dialog
            [cast]="noCast"
            [projectId]="at.kind === 'project' ? at.projectId : null"
            [projectName]="at.kind === 'project' ? at.projectName : null"
            [groupIds]="groupIds()"
            saveTargets="everywhere"
            [defaultSaveTarget]="saveTarget()"
            (saved)="mutator().refresh()"
            (closed)="asking.set(false)"
          />
        }
      }
    }
  `,
})
export class ScenariosManager {
  readonly mutator = input.required<ScenarioMutator>();
  /** Names the scope in the default's label and the editor: "project", "group" or "general". */
  readonly scopeLabel = input.required<string>();
  readonly emptyMessage = input("No scenarios yet. Create one and it'll be offered when starting new chats.");
  /** The shelf being managed; offers the Host's Scenario Builder when set. */
  readonly shelf = input<ScenarioShelf>();

  private readonly dialogs = inject(DialogService);
  protected readonly imagesHidden = inject(IMAGES_HIDDEN);
  protected readonly hostAvatar = HOST_AVATAR;
  protected readonly noCast = [];

  protected readonly asking = signal(false);
  /** The editor, while it is open: on a scenario, or on a new one. */
  protected readonly editor = signal<{ scenario: Scenario | null } | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly groupIds = computed(() => {
    const at = this.shelf();
    return at?.kind === 'group' ? [at.groupId] : [];
  });
  protected readonly saveTarget = computed(() => {
    const at = this.shelf();
    return at ? shelfSaveTarget(at) : undefined;
  });

  protected openEditor(scenario: Scenario | null): void {
    this.editor.set({ scenario });
  }

  /** What the editor calls to file what was written. */
  protected readonly save = async (input: ScenarioEditorInput): Promise<ScenarioWriteResult> => {
    this.actionError.set(null);
    const { filename, ...fields } = input;
    const editing = this.editor()?.scenario;
    if (editing) return this.mutator().updateScenario(editing.path, fields);
    if (!filename) return { ok: false, error: 'Filename is required for new scenarios.' };
    return this.mutator().createScenario({ filename, ...fields });
  };

  protected async remove(scenario: Scenario): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: `Delete scenario "${scenario.name}"? This cannot be undone.`,
      confirmLabel: 'Delete scenario',
      tone: 'danger',
    });
    if (confirmed) await this.act(() => this.mutator().deleteScenario(scenario.path));
  }

  protected async rename(scenario: Scenario): Promise<void> {
    const next = await this.dialogs.prompt(`Rename scenario "${scenario.filename}" to:`, scenario.filename);
    const trimmed = next?.trim();
    if (!trimmed || trimmed === scenario.filename) return;
    await this.act(() => this.mutator().renameScenario(scenario.path, trimmed));
  }

  protected async setDefault(scenario: Scenario): Promise<void> {
    if (scenario.isDefault) return;
    await this.act(() => this.mutator().setDefaultScenario(scenario.path));
  }

  protected async toggleArchived(scenario: Scenario): Promise<void> {
    await this.act(() => this.mutator().setScenarioArchived(scenario.path, !scenario.archived));
  }

  private async act(change: () => Promise<ScenarioWriteResult>): Promise<void> {
    this.actionError.set(null);
    const result = await change();
    if (!result.ok) this.actionError.set(result.error);
  }
}
