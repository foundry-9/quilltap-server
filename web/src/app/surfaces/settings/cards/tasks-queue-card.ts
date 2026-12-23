import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { TasksQueueCard } from '../../../workspace/tasks-queue/tasks-queue-card';
import { SettingsCardContext } from '../settings-card-context';

/**
 * The Tasks Queue card: the workspace's own list (row A6), opened filtered to
 * the kind a link asked for (`?section=tasks-queue&kind=`).
 */
@Component({
  selector: 'qt-settings-tasks-queue-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TasksQueueCard],
  host: { class: 'contents' },
  template: `<qt-tasks-queue-card [focusKind]="card.focusKind()" />`,
})
export class SettingsTasksQueueCard {
  protected readonly card = inject(SettingsCardContext);
}
