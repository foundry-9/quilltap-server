import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { DisguiseContainer } from '@/lib/disguises/container';

import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { DisguisesPanel } from '../../disguises/disguises-control-dialog';
import { injectDisguiseList } from '../../disguises/disguises-data';

/**
 * A project's Disguises: the shared library on this project's store. The port
 * of `DisguisesCard` (`app/prospero/[id]/components/DisguisesCard.tsx`).
 */
@Component({
  selector: 'qt-project-disguises-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, DisguisesPanel, Icon],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card
      [title]="'Disguises (' + list.disguises().length + ')'"
      description="False faces any character in this project’s chats may be given to wear"
      [open]="expanded()"
      (openChange)="toggled.emit()"
    >
      <qt-icon qtCollapsibleCardIcon name="mask" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <qt-disguises-panel [container]="container()" />
      </ng-template>
    </qt-collapsible-card>
  `,
})
export class ProjectDisguisesCard {
  readonly projectId = input.required<string>();
  readonly expanded = input(false);
  readonly toggled = output<void>();

  protected readonly container = computed<DisguiseContainer>(() => ({ scope: 'project', id: this.projectId() }));
  protected readonly list = injectDisguiseList(this.container, { includeArchived: false });
}
