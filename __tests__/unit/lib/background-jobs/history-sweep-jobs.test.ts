/**
 * The history sweep's two job doors: the daily tick's step
 * (`enqueueDueHistorySweeps`), which queues one HISTORY_SWEEP per due history
 * unless one is already in flight, and the handler (`handleHistorySweep`),
 * which continues itself while unread lines remain, numbered, up to a limit.
 */

import { enqueueDueHistorySweeps } from '@/lib/background-jobs/maintenance/history-sweeps'
import { handleHistorySweep } from '@/lib/background-jobs/handlers/history-sweep'
import { findHistoriesDueForSweep, runHistorySweep } from '@/lib/history/sweep'
import { enqueueHistorySweep, isHistorySweepInFlight } from '@/lib/background-jobs/queue-service'
import type { BackgroundJob } from '@/lib/schemas/types'
import type { History } from '@/lib/schemas/history.types'

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})
jest.mock('@/lib/history/sweep', () => ({ findHistoriesDueForSweep: jest.fn(), runHistorySweep: jest.fn() }))
jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueHistorySweep: jest.fn(), isHistorySweepInFlight: jest.fn() }))

function history(id: string): History {
  return {
    id, ownerKind: 'project', ownerId: '11111111-1111-4111-8111-111111111111', sweepEnabled: true,
    sourceProjectIds: [], sweepFrom: '2026-11-01T00:00:00.000Z', lastSweptAt: null,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
  }
}

function job(payload: Record<string, unknown>): BackgroundJob {
  return { id: 'job-1', type: 'HISTORY_SWEEP', payload } as unknown as BackgroundJob
}

function sweepResult(more: boolean) {
  return { historyId: 'h-1', chatsRead: 1, slicesDrafted: 6, itemCount: 3, entryPaths: [], more }
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('enqueueDueHistorySweeps', () => {
  it('queues one sweep per due history, skipping one already in flight', async () => {
    jest.mocked(findHistoriesDueForSweep).mockResolvedValue([history('h-1'), history('h-2'), history('h-3')])
    jest.mocked(isHistorySweepInFlight).mockImplementation(async (id: string) => id === 'h-2')

    const summary = await enqueueDueHistorySweeps(1_000)

    expect(findHistoriesDueForSweep).toHaveBeenCalledWith(1_000)
    expect(summary).toEqual({ enqueued: 2, alreadyRunning: 1 })
    expect(jest.mocked(enqueueHistorySweep).mock.calls.map(c => c[0])).toEqual([{ historyId: 'h-1' }, { historyId: 'h-3' }])
  })

  it('goes on to the next history when one fails to queue', async () => {
    jest.mocked(findHistoriesDueForSweep).mockResolvedValue([history('h-1'), history('h-2')])
    jest.mocked(isHistorySweepInFlight).mockResolvedValue(false)
    jest.mocked(enqueueHistorySweep).mockRejectedValueOnce(new Error('queue full')).mockResolvedValueOnce(undefined as never)

    expect(await enqueueDueHistorySweeps()).toEqual({ enqueued: 1, alreadyRunning: 0 })
    expect(enqueueHistorySweep).toHaveBeenCalledTimes(2)
  })
})

describe('handleHistorySweep', () => {
  it('stops when nothing more remains', async () => {
    jest.mocked(runHistorySweep).mockResolvedValue(sweepResult(false))

    await handleHistorySweep(job({ historyId: 'h-1' }))

    expect(runHistorySweep).toHaveBeenCalledWith({ historyId: 'h-1', ignoreWait: undefined })
    expect(enqueueHistorySweep).not.toHaveBeenCalled()
  })

  it('queues its numbered continuation, keeping "sweep now", while more remains', async () => {
    jest.mocked(runHistorySweep).mockResolvedValue(sweepResult(true))

    await handleHistorySweep(job({ historyId: 'h-1', ignoreWait: true, continuation: 3 }))

    expect(runHistorySweep).toHaveBeenCalledWith({ historyId: 'h-1', ignoreWait: true })
    expect(enqueueHistorySweep).toHaveBeenCalledWith({ historyId: 'h-1', ignoreWait: true, continuation: 4 })
  })

  it('leaves the rest to the next tick after twenty continuations', async () => {
    jest.mocked(runHistorySweep).mockResolvedValue(sweepResult(true))

    await handleHistorySweep(job({ historyId: 'h-1', continuation: 19 }))
    expect(enqueueHistorySweep).toHaveBeenCalledWith({ historyId: 'h-1', ignoreWait: undefined, continuation: 20 })

    jest.mocked(enqueueHistorySweep).mockClear()
    await handleHistorySweep(job({ historyId: 'h-1', continuation: 20 }))
    expect(enqueueHistorySweep).not.toHaveBeenCalled()
  })

  it('lets a failed sweep fail the job', async () => {
    jest.mocked(runHistorySweep).mockRejectedValue(new Error("The history's store cannot take a write: read-only"))
    await expect(handleHistorySweep(job({ historyId: 'h-1' }))).rejects.toThrow(/read-only/)
    expect(enqueueHistorySweep).not.toHaveBeenCalled()
  })
})
