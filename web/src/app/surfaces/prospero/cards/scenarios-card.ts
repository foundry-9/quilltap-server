import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { queryKeys } from '@/lib/query/keys';
import type { ScenarioShelf } from '@/lib/ui/scenario/save-scene';

import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { injectScenarioMutator } from '../../scenarios/scenario-mutator';
import { ScenariosManager } from '../../scenarios/scenarios-manager';

/**
 * The project's `Scenarios/` shelf on its page: the port of `ScenariosCard`
 * (`app/prospero/[id]/components/ScenariosCard.tsx`) and `useProjectScenarios`.
 * The shelf itself is `qt-scenarios-manager`.
 */
@Component({
  selector: 'qt-project-scenarios-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon, ScenariosManager],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card
      [title]="'Scenarios (' + mutator.scenarios().length + ')'"
      description="Reusable starting scenes for new chats in this project"
      [open]="expanded()"
      (openChange)="toggled.emit()"
    >
      <qt-icon qtCollapsibleCardIcon name="scenarios" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <qt-scenarios-manager
          [mutator]="mutator"
          scopeLabel="project"
          [shelf]="shelf()"
          emptyMessage="No scenarios yet. Create one and it'll be offered when starting new chats in this project."
        />
      </ng-template>
    </qt-collapsible-card>
  `,
})
export class ProjectScenariosCard {
  readonly projectId = input.required<string>();
  /** Offered as the Host's default place to save a scene. */
  readonly projectName = input<string>();
  readonly expanded = input(false);
  readonly toggled = output<void>();

  protected readonly mutator = injectScenarioMutator(
    () => `/api/v1/projects/${this.projectId()}/scenarios`,
    (includeArchived) => queryKeys.scenarios.project(this.projectId(), includeArchived),
  );
  protected readonly shelf = computed<ScenarioShelf>(() => ({
    kind: 'project',
    projectId: this.projectId(),
    projectName: this.projectName(),
  }));
}
