/**
 * What a held job reads as in the Tasks Queue's Job Details dialog.
 *
 * Moved from `components/tools/tasks-queue/TaskDetails.tsx` (5.0 port, A6), so
 * the React dialog and the Angular one share the wording. Client-safe:
 * imports nothing but a type.
 *
 * @module lib/background-jobs/job-hold-labels
 */

import type { JobHoldReason } from '@/lib/schemas/job-hold'

/** What a held job's status and schedule read as, by why it waits. */
export const HOLD_LABELS: Record<JobHoldReason, string> = {
  'next-turn': 'Waiting for the next turn',
  'api-key': 'Waiting for an API key',
}
