import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { InventoryContainer } from '@/lib/inventory/container';

import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { InventoryPanel } from '../../inventory/inventory-control-dialog';
import { injectInventoryList } from '../../inventory/inventory-data';

/**
 * A project's Inventory shelf: the shared Inventory on this project's store.
 * The port of `InventoryCard` (`app/prospero/[id]/components/InventoryCard.tsx`).
 */
@Component({
  selector: 'qt-project-inventory-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon, InventoryPanel],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card
      [title]="'Inventory (' + list.items().length + ')'"
      description="Objects, kits and archetypes every character in this project can carry"
      [open]="expanded()"
      (openChange)="toggled.emit()"
    >
      <qt-icon qtCollapsibleCardIcon name="inventory" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <qt-inventory-panel [container]="container()" [projectId]="projectId()" />
      </ng-template>
    </qt-collapsible-card>
  `,
})
export class ProjectInventoryCard {
  readonly projectId = input.required<string>();
  readonly expanded = input(false);
  readonly toggled = output<void>();

  protected readonly container = computed<InventoryContainer>(() => ({ scope: 'project', id: this.projectId() }));
  protected readonly list = injectInventoryList(this.container, { includeArchived: false });
}
