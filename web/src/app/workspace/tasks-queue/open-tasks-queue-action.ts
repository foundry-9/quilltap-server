/**
 * The "Open Tasks Queue" action a toast carries when it says work was queued:
 * the port of `useOpenTasksQueueAction`
 * (`components/tools/tasks-queue/hooks/useOpenTasksQueueAction.ts`).
 *
 * Opens the Settings tab at the Tasks Queue card in the workspace, so a
 * streaming Salon in another tab is never torn down. The caller names the job
 * type it queued; the queue opens filtered to that type's activity kind
 * (`JOB_TYPE_ACTIVITY`), or unfiltered for a type no chip counts.
 */

import { inject } from '@angular/core';

import { JOB_TYPE_ACTIVITY } from '@/lib/background-jobs/activity-kinds';
import type { BackgroundJobType } from '@/lib/schemas/job.types';
import { tasksQueueHref } from '@/lib/settings/hrefs';
import type { ToastAction } from '@/lib/ui/toast-store';
import { openHrefInWorkspace } from '@/lib/ui/workspace-navigation';

import { WorkspaceService } from '../workspace.service';

export const OPEN_TASKS_QUEUE_LABEL = 'Open Tasks Queue';

/** Call it in an injection context. */
export function injectOpenTasksQueueAction(queuedJobType: BackgroundJobType): ToastAction {
  const workspace = inject(WorkspaceService);
  const href = tasksQueueHref(JOB_TYPE_ACTIVITY[queuedJobType] ?? undefined);
  return {
    label: OPEN_TASKS_QUEUE_LABEL,
    onClick: () => {
      openHrefInWorkspace(href, workspace.openTab);
    },
  };
}
