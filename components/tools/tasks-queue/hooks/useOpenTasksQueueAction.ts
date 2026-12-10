'use client'

/**
 * The "Open Tasks Queue" action a toast carries when it says work was queued.
 *
 * Opens the Settings tab at the Tasks Queue card through
 * `useWorkspaceNavigate`, so a streaming Salon in another tab is never torn
 * down by a route change.
 *
 * @module components/tools/tasks-queue/hooks/useOpenTasksQueueAction
 */

import { useMemo } from 'react'
import { useWorkspaceNavigate } from '@/components/workspace/useWorkspaceNavigate'
import { tasksQueueHref } from '@/lib/settings/hrefs'
import type { ToastAction } from '@/lib/toast'

export const OPEN_TASKS_QUEUE_LABEL = 'Open Tasks Queue'

export function useOpenTasksQueueAction(): ToastAction {
  const navigate = useWorkspaceNavigate()
  return useMemo(
    () => ({ label: OPEN_TASKS_QUEUE_LABEL, onClick: () => navigate(tasksQueueHref()) }),
    [navigate],
  )
}
