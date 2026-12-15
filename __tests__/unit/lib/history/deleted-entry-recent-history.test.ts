/**
 * A history entry the operator deleted (or cleared once its document was
 * gone) leaves Recent History (M6, 4.19.0 bug hunt). Before, both settled the
 * filing as `reviewed` — the same state as a kept entry — and
 * `findRecentEntries` went on offering its leads in every character's recap.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueHistorySweep: jest.fn(), isHistorySweepInFlight: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({ getHistorySettings: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/history/store', () => ({
  ...jest.requireActual('@/lib/history/store'),
  deleteHistoryDocument: jest.fn(async () => 'deleted'),
}))
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

import { clearGoneEntry, deleteEntry } from '@/lib/history/manage'
import { HistoryFilingsRepository } from '@/lib/database/repositories/history-filings.repository'
import { getRepositories } from '@/lib/repositories/factory'
import type { HistoryFiling } from '@/lib/schemas/history.types'

function filing(id: string, status: HistoryFiling['status'], filedAt: string): HistoryFiling {
  return {
    id, historyId: 'h1', kind: 'entry', origin: 'sweep', sceneCloseId: null, mountPointId: 'mp-1',
    path: `Knowledge/History/${id}.md`, runId: 'run', leads: [`lead ${id}`], sources: [], itemCount: 1,
    facts: [], proposedText: null, baseMtime: null, status, filedAt, settledAt: null,
    createdAt: filedAt, updatedAt: filedAt,
  } as HistoryFiling
}

describe('deleted history entries and Recent History', () => {
  const markSettled = jest.fn()
  beforeEach(() => {
    markSettled.mockReset()
    jest.mocked(getRepositories).mockReturnValue({
      histories: { findByOwner: jest.fn(async () => ({ id: 'h1' })) },
      historyFilings: {
        findById: jest.fn(async (id: string) => filing(id, 'unreviewed', '2026-12-01T00:00:00.000Z')),
        markSettled,
      },
    } as never)
  })

  it('deleting an entry settles it as discarded, not reviewed', async () => {
    await expect(deleteEntry('project', 'p1', 'f1')).resolves.toBe('deleted')
    expect(markSettled).toHaveBeenCalledWith('f1', 'discarded', expect.any(String))
  })

  it('clearing a gone entry settles it as discarded', async () => {
    await clearGoneEntry('project', 'p1', 'f1')
    expect(markSettled).toHaveBeenCalledWith('f1', 'discarded', expect.any(String))
  })

  it('findRecentEntries leaves discarded entries out', async () => {
    const repo = new HistoryFilingsRepository()
    const strictRead = repo as unknown as { findByFilterOrThrow: (filter: unknown) => Promise<HistoryFiling[]> }
    jest.spyOn(strictRead, 'findByFilterOrThrow').mockResolvedValue([
      filing('kept', 'reviewed', '2026-12-01T00:00:00.000Z'),
      filing('gone', 'discarded', '2026-12-02T00:00:00.000Z'),
      filing('fresh', 'unreviewed', '2026-12-03T00:00:00.000Z'),
    ])
    const rows = await repo.findRecentEntries(['h1'], 5)
    expect(rows.map(r => r.id)).toEqual(['fresh', 'kept'])
  })
})
