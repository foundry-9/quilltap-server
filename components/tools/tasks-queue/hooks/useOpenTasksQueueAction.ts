'use client'

/**
 * The "Open Tasks Queue" action a toast carries when it says work was queued.
 *
 * Opens the Settings tab at the Tasks Queue card through
 * `useWorkspaceNavigate`, so a streaming Salon in another tab is never torn
 * down by a route change. The caller names the job type it queued; the queue
 * opens filtered to that type's activity kind (`JOB_TYPE_ACTIVITY`), or
 * unfiltered for a type no chip counts.
 *
 * @module components/tools/tasks-queue/hooks/useOpenTasksQueueAction
 */

import { useMemo } from 'react'
import { useWorkspaceNavigate } from '@/components/workspace/useWorkspaceNavigate'
import { JOB_TYPE_ACTIVITY } from '@/lib/background-jobs/activity-kinds'
import { tasksQueueHref } from '@/lib/settings/hrefs'
import type { BackgroundJobType } from '@/lib/schemas/job.types'
import type { ToastAction } from '@/lib/toast'

export const OPEN_TASKS_QUEUE_LABEL = 'Open Tasks Queue'

export function useOpenTasksQueueAction(queuedJobType: BackgroundJobType): ToastAction {
  const navigate = useWorkspaceNavigate()
  const href = tasksQueueHref(JOB_TYPE_ACTIVITY[queuedJobType] ?? undefined)
  return useMemo(
    () => ({ label: OPEN_TASKS_QUEUE_LABEL, onClick: () => navigate(href) }),
    [navigate, href],
  )
}
