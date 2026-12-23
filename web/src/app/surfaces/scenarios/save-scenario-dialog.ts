import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { errorSentence } from '@/lib/api/contract/errors';
import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  byName,
  saveSceneRequest,
  savedSceneTarget,
  shownSaveTarget,
  type NamedRow,
  type SaveScenarioTargetKey,
  type ScenarioBuilderCastMember,
} from '@/lib/ui/scenario/save-scene';
import type { SavedScenarioTarget } from '@/lib/ui/scenario/saved-target';

import { injectCharactersList } from '../../data/characters-list';
import { injectGroups } from '../../data/groups';
import { injectProjects } from '../../data/projects';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';

/** The sentence for a save that was not taken. */
function failure(err: unknown): string {
  if (err instanceof ApiFetchError) {
    return errorSentence(err.info) ?? `The scenario could not be filed (HTTP ${err.status}).`;
  }
  return getErrorMessage(err, 'The scenario could not be filed.');
}

/**
 * "Save as scenario…": files the Host's scene in Quilltap General, a project,
 * a group, or one character's own scenarios. The port of `SaveScenarioDialog`
 * (`components/scenario-builder/SaveScenarioDialog.tsx`). It sends to that
 * home's own create route; a taken name is refused there and the dialog stays
 * open for another. Mount it while it is wanted (`@if`).
 *
 * Which homes are offered depends on where the builder was opened. Beside a
 * chat's scenario box (`targets: 'cast'`) they are the ones that chat could
 * use: General, its project, its cast's groups, its cast. From a scenarios
 * shelf (`targets: 'everywhere'`) every home is offered, with the shelf's own
 * preselected.
 */
@Component({
  selector: 'qt-save-scenario-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="File this scene as a scenario"
      maxWidth="md"
      [closeOnClickOutside]="false"
      [dirty]="false"
      (closed)="close()"
    >
      <div class="space-y-4">
        <div>
          <label for="save-scenario-name" class="qt-label mb-1 block">Name</label>
          <input
            #nameField
            id="save-scenario-name"
            type="text"
            class="qt-input"
            maxlength="100"
            [value]="name()"
            [disabled]="saving()"
            (input)="name.set(nameField.value)"
          />
        </div>
        <div>
          <label for="save-scenario-description" class="qt-label mb-1 block">Description (optional)</label>
          <input
            #descriptionField
            id="save-scenario-description"
            type="text"
            class="qt-input"
            maxlength="500"
            [value]="description()"
            [disabled]="saving() || forCharacter()"
            (input)="description.set(descriptionField.value)"
          />
          @if (forCharacter()) {
            <p class="mt-1 text-xs qt-text-muted">A character’s own scenarios keep a title and a body only.</p>
          }
        </div>
        <div>
          <label for="save-scenario-target" class="qt-label mb-1 block">Where it lives</label>
          <select
            #targetField
            id="save-scenario-target"
            class="qt-select"
            [disabled]="saving()"
            (change)="chosenTarget.set(targetField.value)"
          >
            <option value="general" [selected]="target() === 'general'">Quilltap General</option>
            @for (tier of tiers(); track tier.label) {
              <optgroup [label]="tier.label">
                @for (home of tier.homes; track home.value) {
                  <option [value]="home.value" [selected]="target() === home.value">{{ home.label }}</option>
                }
              </optgroup>
            }
          </select>
        </div>
        @if (error(); as message) {
          <p role="alert" class="text-sm qt-text-danger">{{ message }}</p>
        }
      </div>

      <ng-container qtModalFooter>
        <div class="flex justify-end gap-2">
          <button type="button" class="qt-button-secondary" [disabled]="saving()" (click)="closed.emit()">Cancel</button>
          <button type="button" class="qt-button-primary" [disabled]="saving()" (click)="save()">{{ saving() ? 'Filing…' : 'Save' }}</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class SaveScenarioDialog implements OnInit {
  /** The scene to file. */
  readonly body = input.required<string>();
  readonly defaultName = input.required<string>();
  readonly projectId = input<string | null>();
  readonly projectName = input<string | null>();
  /** The cast: their groups and their own scenario lists are offered. */
  readonly cast = input.required<readonly ScenarioBuilderCastMember[]>();
  /** `cast`: the homes this chat could use. `everywhere`: every home there is. */
  readonly targets = input<'cast' | 'everywhere'>('cast');
  /** The home to preselect; General while it is not on offer. */
  readonly defaultTarget = input<SaveScenarioTargetKey>();

  readonly saved = output<SavedScenarioTarget>();
  readonly closed = output<void>();

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  protected readonly name = signal('');
  protected readonly description = signal('');
  /** Null until the operator picks: the preselected home stands in, once the lists that offer it arrive. */
  protected readonly chosenTarget = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  private readonly everywhere = computed(() => this.targets() === 'everywhere');
  private readonly castKey = computed(() =>
    this.cast()
      .map((c) => c.id)
      .sort()
      .join(','),
  );
  private readonly castGroups = injectQuery(() => {
    const ids = this.castKey();
    return {
      queryKey: queryKeys.groups.byCharacters(ids),
      queryFn: ({ signal: aborted }: { signal: AbortSignal }) =>
        apiFetch<{ groups: NamedRow[] }>(`/api/v1/groups?characterIds=${encodeURIComponent(ids)}`, { signal: aborted }),
      enabled: !this.everywhere() && ids.length > 0,
    };
  });
  private readonly allGroups = injectGroups<NamedRow>(() => ({ enabled: this.everywhere() }));
  private readonly allProjects = injectProjects<NamedRow>(() => ({ enabled: this.everywhere() }));
  // The list leaves archived characters out: a tombstone takes no new scenarios.
  private readonly allCharacters = injectCharactersList<NamedRow>(undefined, () => ({ enabled: this.everywhere() }));

  private readonly homes = computed(() => {
    if (this.everywhere()) {
      return {
        projects: byName(this.allProjects.data() ?? []),
        groups: byName(this.allGroups.data() ?? []),
        characters: byName(this.allCharacters.data() ?? []),
      };
    }
    const projectId = this.projectId();
    return {
      projects: projectId ? [{ id: projectId, name: this.projectName() || 'this project' }] : [],
      groups: byName(this.castGroups.data()?.groups ?? []),
      characters: this.cast(),
    };
  });
  protected readonly tiers = computed(() => {
    const { projects, groups, characters } = this.homes();
    return [
      { label: 'Projects', homes: projects.map((p) => ({ value: `project:${p.id}`, label: `Project: ${p.name}` })) },
      { label: 'Groups', homes: groups.map((g) => ({ value: `group:${g.id}`, label: `Group: ${g.name}` })) },
      { label: 'Characters', homes: characters.map((c) => ({ value: `character:${c.id}`, label: `${c.name}’s scenarios` })) },
    ].filter((tier) => tier.homes.length > 0);
  });
  protected readonly target = computed(() => shownSaveTarget(this.chosenTarget(), this.defaultTarget(), this.homes()));
  protected readonly forCharacter = computed(() => this.target().startsWith('character:'));

  ngOnInit(): void {
    this.name.set(this.defaultName());
  }

  protected close(): void {
    if (!this.saving()) this.closed.emit();
  }

  protected async save(): Promise<void> {
    const name = this.name().trim();
    if (!name) return this.error.set('A scenario wants a name before it can be filed.');
    this.saving.set(true);
    this.error.set(null);
    const target = this.target();
    const body = this.body();
    try {
      const request = saveSceneRequest(target, { name, description: this.description(), body });
      if (!request) return this.error.set('Choose where the scenario should live.');
      const data = await apiFetch<{ path?: string; scenario?: { id?: string } }>(request.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request.payload),
      });
      const saved = savedSceneTarget(target, data, { name, body });
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.scenarios.all });
      this.toasts.success(`“${name}” has been filed among the scenarios.`);
      if (saved) this.saved.emit(saved);
      this.closed.emit();
    } catch (err) {
      this.error.set(failure(err));
    } finally {
      this.saving.set(false);
    }
  }
}
