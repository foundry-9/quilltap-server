/**
 * The characters' Log keeps its own retention (refactor 4.17, Phase 1, T-a).
 *
 * `log_entries` is story content that characters write with
 * `log_create_entry` and read back. It used to be pruned on the LLM logs'
 * retention, and only when LLM logging was switched on, because the scheduler
 * enqueued `LLM_LOG_CLEANUP` for LLM logging alone. Now:
 *
 *  - `characterLog.retentionDays` (an instance setting, default 0 = keep every
 *    line) decides how long the Log keeps its lines, whether or not LLM logging
 *    is on;
 *  - `llmLoggingSettings.retentionDays` decides how long the LLM logs are kept,
 *    and only while LLM logging is on.
 *
 * The scheduler reads both and enqueues one job carrying each retention; the
 * handler prunes each table on its own number.
 */

import { runScheduledCleanup } from '@/lib/background-jobs/scheduled-cleanup'
import { handleLLMLogCleanup } from '@/lib/background-jobs/handlers/llm-log-cleanup'
import { enqueueLLMLogCleanup } from '@/lib/background-jobs/queue-service'
import { getRepositories } from '@/lib/repositories/factory'
import { rawQuery } from '@/lib/database/manager'
import { SINGLE_USER_ID } from '@/lib/auth/single-user'
import { getInstanceSettings } from '@/lib/instance-settings'
import type { BackgroundJob } from '@/lib/schemas/types'

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  },
}))

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueLLMLogCleanup: jest.fn(),
}))

/** The `instance_settings` table, key → stored JSON. */
let instanceSettings: Map<string, string>
let llmLogging: { enabled: boolean; retentionDays: number }
let logEntries: { cleanupOldEntries: jest.Mock }
let llmLogs: { cleanupOldLogs: jest.Mock }

function wireRepositories(): void {
  const row = () => ({ userId: SINGLE_USER_ID, llmLoggingSettings: { ...llmLogging } })
  jest.mocked(getInstanceSettings).mockImplementation((async () => row()) as never)
  jest.mocked(getRepositories).mockReturnValue({
    logEntries,
    llmLogs,
  } as never)
}

function wireInstanceSettings(): void {
  jest.mocked(rawQuery).mockImplementation((async (sql: string, params?: unknown[]) => {
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      const value = instanceSettings.get((params as string[])[0])
      return value === undefined ? [] : [{ value }]
    }
    instanceSettings.set((params as string[])[0], (params as string[])[1])
    return { changes: 1 }
  }) as never)
}

function jobWith(payload: Record<string, unknown>): BackgroundJob {
  const now = new Date().toISOString()
  return {
    id: 'job-cleanup',
    userId: SINGLE_USER_ID,
    type: 'LLM_LOG_CLEANUP',
    status: 'PROCESSING',
    payload,
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    lastError: null,
    scheduledAt: now,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  } as BackgroundJob
}

/** Run the scheduler, then the job it enqueued (if any), as the queue would. */
async function runSweep(): Promise<void> {
  await runScheduledCleanup()
  for (const [, payload] of jest.mocked(enqueueLLMLogCleanup).mock.calls) {
    await handleLLMLogCleanup(jobWith(payload as unknown as Record<string, unknown>))
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  instanceSettings = new Map()
  llmLogging = { enabled: false, retentionDays: 30 }
  logEntries = { cleanupOldEntries: jest.fn().mockResolvedValue(3) }
  llmLogs = { cleanupOldLogs: jest.fn().mockResolvedValue(5) }
  jest.mocked(enqueueLLMLogCleanup).mockResolvedValue('job-cleanup')
  wireRepositories()
  wireInstanceSettings()
})

describe('the Log keeps its own retention', () => {
  it('with LLM logging off and Log retention 7, prunes Log lines on 7 and no LLM logs', async () => {
    instanceSettings.set('characterLog', JSON.stringify({ retentionDays: 7 }))
    llmLogging = { enabled: false, retentionDays: 30 }

    await runSweep()

    expect(logEntries.cleanupOldEntries).toHaveBeenCalledTimes(1)
    expect(logEntries.cleanupOldEntries).toHaveBeenCalledWith(7)
    expect(llmLogs.cleanupOldLogs).not.toHaveBeenCalled()
  })

  it('by default keeps every Log line, while LLM logs are still pruned on their own days', async () => {
    llmLogging = { enabled: true, retentionDays: 30 }

    await runSweep()

    expect(logEntries.cleanupOldEntries).not.toHaveBeenCalled()
    expect(llmLogs.cleanupOldLogs).toHaveBeenCalledWith(SINGLE_USER_ID, 30)
  })

  it('the scheduler enqueues for Log retention alone', async () => {
    instanceSettings.set('characterLog', JSON.stringify({ retentionDays: 7 }))
    llmLogging = { enabled: false, retentionDays: 30 }

    const result = await runScheduledCleanup()

    expect(enqueueLLMLogCleanup).toHaveBeenCalledTimes(1)
    expect(enqueueLLMLogCleanup).toHaveBeenCalledWith(SINGLE_USER_ID, {
      userId: SINGLE_USER_ID,
      logRetentionDays: 7,
    })
    expect(result).toEqual({ usersProcessed: 1, jobsEnqueued: 1 })
  })
})
