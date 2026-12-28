/**
 * Background Jobs Module
 *
 * Provides a database-backed queue system for processing cheap LLM tasks
 * in the background, one at a time to avoid rate limiting.
 *
 * Memory extraction runs once per chat turn (not once per assistant
 * message); jobs are dedup'd at enqueue time on (chatId,
 * turnOpenerMessageId).
 */

// Queue service - enqueueing jobs
export {
  enqueueJob,
  enqueueOperatorJob,
  enqueueMemoryExtraction,
  enqueueContextSummary,
  enqueueTitleUpdate,
  enqueueLLMLogCleanup,
  enqueueMemoryExtractionBatch,
  enqueueMemoryRegenerateChat,
  getJobStatus,
  getQueueStats,
  getActiveCountsByType,
  getActivitySnapshot,
  cancelJob,
  getPendingJobsForChat,
  type EnqueueJobOptions,
  type MemoryExtractionPayload,
  type ContextSummaryPayload,
  type TitleUpdatePayload,
  type LLMLogCleanupPayload,
} from './queue-service';

// Processor - processing jobs (now backed by a forked child process)
export {
  startProcessor,
  stopProcessor,
  suspendProcessor,
  resumeProcessor,
  isProcessorRunning,
  resetStuckJobs,
  ensureProcessorRunning,
  getProcessorStatus,
  wakeProcessor,
  notifyChild,
} from './processor';

// Handler types
export type { JobHandler } from './handlers';

// Every interval scheduler, held for a lock or a wipe and resumed after it
export { suspendIntervalSchedulers, resumeIntervalSchedulers } from './interval-scheduler';

// Scheduled cleanup
export {
  scheduleCleanup,
  stopCleanupScheduler,
  isCleanupSchedulerRunning,
  runScheduledCleanup,
  triggerUserCleanup,
} from './scheduled-cleanup';

// Scheduled danger scan
export {
  scheduleDangerScan,
  stopDangerScanScheduler,
  isDangerScanSchedulerRunning,
  runScheduledDangerScan,
} from './scheduled-danger-scan';

// Scheduled retention & cleanup maintenance
export {
  scheduleMaintenance,
  stopMaintenanceScheduler,
  isMaintenanceSchedulerRunning,
  runScheduledMaintenance,
  type MaintenanceSweepSummary,
} from './scheduled-maintenance';
