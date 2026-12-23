import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { Group } from '@/lib/groups/group-page';

import { EmptyStatePanel } from '../../../ui/empty-state';
import { GroupCard } from './group-card';

/**
 * The shelf's groups, or the invitation to make the first one: the port of
 * `GroupsGrid` (`app/aurora/components/GroupsGrid.tsx`).
 */
@Component({
  selector: 'qt-groups-grid',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyStatePanel, GroupCard],
  host: { class: 'contents' },
  template: `
    @if (groups().length === 0) {
      <qt-empty-state-panel>
        <p class="mb-4 text-lg qt-text-secondary">No groups yet</p>
        <button type="button" class="qt-text-primary hover:qt-text-brand/80" (click)="createAsked.emit()">
          Create your first group
        </button>
      </qt-empty-state-panel>
    } @else {
      <div class="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
        @for (group of groups(); track group.id) {
          <qt-group-card [group]="group" (opened)="opened.emit(group.id)" (deleteAsked)="deleteAsked.emit(group.id)" />
        }
      </div>
    }
  `,
})
export class GroupsGrid {
  readonly groups = input.required<Group[]>();
  readonly createAsked = output<void>();
  readonly opened = output<string>();
  readonly deleteAsked = output<string>();
}
