/**
 * The text colour a job's status wears in the queue list and its detail dialog.
 *
 * Moved from `components/tools/tasks-queue/job-status.ts` (5.0 port, A6), so
 * the React queue and the Angular one share it.
 *
 * @module lib/background-jobs/job-status-color
 */
export function jobStatusColor(status: string): string {
  switch (status) {
    case 'PROCESSING':
      return 'qt-text-info'
    case 'PENDING':
      return 'qt-text-warning'
    case 'FAILED':
      return 'qt-text-destructive'
    case 'PAUSED':
      return 'qt-text-warning'
    case 'HELD':
      return 'qt-text-warning'
    default:
      return 'qt-text-secondary'
  }
}
