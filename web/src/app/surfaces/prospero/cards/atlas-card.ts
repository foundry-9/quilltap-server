import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { AtlasContainer } from '@/lib/atlas/container';

import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { AtlasPanel } from '../../atlas/atlas-control-dialog';
import { injectAtlasList } from '../../atlas/atlas-data';

/**
 * A project's Atlas: the shared Atlas on this project's store. The port of
 * `AtlasCard` (`app/prospero/[id]/components/AtlasCard.tsx`).
 */
@Component({
  selector: 'qt-project-atlas-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasPanel, CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card
      [title]="'The Atlas (' + list.entries().length + ')'"
      description="The vehicles, houses, devices and places of this project’s world"
      [open]="expanded()"
      (openChange)="toggled.emit()"
    >
      <qt-icon qtCollapsibleCardIcon name="atlas" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <qt-atlas-panel [container]="container()" />
      </ng-template>
    </qt-collapsible-card>
  `,
})
export class ProjectAtlasCard {
  readonly projectId = input.required<string>();
  readonly expanded = input(false);
  readonly toggled = output<void>();

  protected readonly container = computed<AtlasContainer>(() => ({ scope: 'project', id: this.projectId() }));
  protected readonly list = injectAtlasList(this.container, { includeArchived: false });
}
