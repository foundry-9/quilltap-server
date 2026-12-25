/**
 * What `GET /api/v1/system/tools?action=tasks-queue` answers with, as the card
 * reads it: `lib/background-jobs/tasks-queue-types`.
 */
export type { QueueStats, ProcessorStatus, JobDetail, QueueData } from '@/lib/background-jobs/tasks-queue-types';
