import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';

import type { ScenarioShelf } from '@/lib/ui/scenario/save-scene';

import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { injectScenarioMutator } from '../../scenarios/scenario-mutator';
import { ScenariosManager } from '../../scenarios/scenarios-manager';

/**
 * The group's `Scenarios/` shelf on its page: the port of `GroupScenariosCard`
 * (`app/aurora/groups/components/GroupScenariosCard.tsx`). The shelf itself is
 * lane L20's `qt-scenarios-manager`.
 */
@Component({
  selector: 'qt-group-scenarios-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon, ScenariosManager],
  host: { class: 'block' },
  template: `
    <qt-collapsible-card
      [title]="'Scenarios (' + mutator.scenarios().length + ')'"
      description="Reusable starting scenes offered whenever a member takes a seat"
      [(open)]="expanded"
    >
      <qt-icon qtCollapsibleCardIcon name="scenarios" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <qt-scenarios-manager
          [mutator]="mutator"
          scopeLabel="group"
          [shelf]="shelf()"
          emptyMessage="No scenarios yet. Create one and it'll be offered whenever a member of this group joins a new chat."
        />
      </ng-template>
    </qt-collapsible-card>
  `,
})
export class GroupScenariosCard {
  readonly groupId = input.required<string>();
  readonly expanded = model(false);

  protected readonly mutator = injectScenarioMutator(() => `/api/v1/groups/${this.groupId()}/scenarios`);
  protected readonly shelf = computed<ScenarioShelf>(() => ({ kind: 'group', groupId: this.groupId() }));
}
