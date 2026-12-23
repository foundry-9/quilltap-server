import { ChangeDetectionStrategy, Component } from '@angular/core';

import { queryKeys } from '@/lib/query/keys';
import type { ScenarioShelf } from '@/lib/ui/scenario/save-scene';

import { Icon } from '../../ui/icon';
import { PageTitle } from '../../ui/page-title';
import { onTabActivated } from '../../workspace/workspace-tab';
import { injectScenarioMutator } from './scenario-mutator';
import { ScenariosManager } from './scenarios-manager';

/**
 * The Scenarios tab: the instance-wide `Scenarios/` folder in the "Quilltap
 * General" store, offered in every New Chat dialog. The port of
 * `ScenariosView` (`app/scenarios/ScenariosView.tsx`).
 */
@Component({
  selector: 'qt-scenarios-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, PageTitle, ScenariosManager],
  host: { class: 'contents' },
  template: `
    <div class="qt-page-container min-h-screen qt-text">
      <div>
        <div class="mb-6 flex items-start gap-3">
          <qt-icon name="scenarios" class="w-8 h-8 qt-text-primary mt-1" />
          <div>
            <qt-page-title kind="scenarios" headingClass="qt-heading-1" />
            <p class="qt-text-secondary qt-body mt-2 max-w-2xl">
              Starting scenes you'd like Quilltap to remember for every conversation, no matter the project or company kept. They live in the “Quilltap General” document store and are offered alongside any project-specific and character-specific scenarios when a new chat begins. When a project sets its own default, that one takes precedence; otherwise the general default you mark below will be pre-selected.
            </p>
          </div>
        </div>

        <div class="qt-card qt-bg-card qt-border rounded-lg p-6">
          <qt-scenarios-manager
            [mutator]="mutator"
            scopeLabel="general"
            [shelf]="shelf"
            emptyMessage="No general scenarios yet. Compose one and it'll appear in every New Chat dialog from now on."
          />
        </div>
      </div>
    </div>
  `,
})
export class ScenariosView {
  protected readonly mutator = injectScenarioMutator('/api/v1/scenarios', queryKeys.scenarios.general);
  protected readonly shelf: ScenarioShelf = { kind: 'general' };

  constructor() {
    // Coming back to the tab reads the list again; what is there stays on screen meanwhile.
    onTabActivated(() => void this.mutator.refresh());
  }
}
