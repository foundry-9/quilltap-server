/**
 * What `GET /api/v1/system/tools?action=tasks-queue` answers with, as the
 * Tasks Queue card reads it.
 *
 * Moved from `components/tools/tasks-queue/types.ts` (5.0 port, A6), so the
 * React queue and the Angular one share the shapes. Types only.
 *
 * @module lib/background-jobs/tasks-queue-types
 */

import type { JobLane } from '@/lib/background-jobs/job-lanes'

export interface QueueStats {
  pending: number
  processing: number
  failed: number
  completed: number
  dead: number
  paused: number
  /** Jobs held for their chat's next turn or for an API key. */
  held: number
  activeTotal: number
}

export interface ProcessorStatus {
  running: boolean
  processing: boolean
  embeddingInFlight: number
  embeddingConcurrency: number
}

export interface JobDetail {
  id: string
  type: string
  typeName: string
  status: 'PENDING' | 'PROCESSING' | 'FAILED' | 'PAUSED' | 'HELD'
  priority: number
  /**
   * The job's lane, as the queue listing reports it; null for a priority no
   * lane uses (a row from an older build, before the first dispatcher start).
   * The single-job endpoint returns the raw row without it, so the card reads
   * the lane from `priority`.
   */
  lane?: JobLane | null
  attempts: number
  maxAttempts: number
  scheduledAt: string
  startedAt: string | null
  lastError: string | null
  estimatedTokens: number
  chatId?: string
  characterName?: string
  /** An avatar refresh held until the chat's next turn. */
  awaitingTurn?: boolean
  /** An embedding job held until its embedding profile has an API key. */
  awaitingKey?: boolean
}

export interface QueueData {
  stats: QueueStats
  jobs: JobDetail[]
  totalEstimatedTokens: number
  processorStatus: ProcessorStatus
  /** Global cap on how many background jobs run at once (1-32, default 4). */
  maxConcurrentJobs: number
}
