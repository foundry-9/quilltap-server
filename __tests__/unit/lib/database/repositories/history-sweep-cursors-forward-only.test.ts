/**
 * A history sweep cursor only moves forward (M1, 4.19.0 bug hunt).
 *
 * A sweep decides its cursor from a read taken when it started, and in the job
 * child its `setCursor` is replayed by the parent later. A scene close filed in
 * between moves the cursor further on; the sweep's replay must not move it
 * back, or the next sweep reads (and files) the close's stretch again.
 *
 * Real SQLite: the check is in the upsert statement itself.
 */

import path from 'path'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/database/repositories/main-db', () => ({ requireMainDb: jest.fn() }))

import { HistorySweepCursorsRepository } from '@/lib/database/repositories/history-sweep-cursors.repository'
import { requireMainDb } from '@/lib/database/repositories/main-db'

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

type Row = { lastMessageId: string; lastMessageAt: string }

describe('HistorySweepCursorsRepository.setCursor', () => {
  let db: { prepare(sql: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown }; exec(sql: string): void; close(): void }
  let repo: HistorySweepCursorsRepository

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`CREATE TABLE "history_sweep_cursors" (
      "id" TEXT PRIMARY KEY, "historyId" TEXT NOT NULL, "chatId" TEXT NOT NULL,
      "lastMessageId" TEXT NOT NULL, "lastMessageAt" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL)`)
    jest.mocked(requireMainDb).mockReturnValue(db as never)
    repo = new HistorySweepCursorsRepository()
    jest.spyOn(repo as unknown as { getCollection(): Promise<unknown> }, 'getCollection').mockResolvedValue({})
  })
  afterEach(() => db.close())

  const read = (): Row => db.prepare(`SELECT "lastMessageId", "lastMessageAt" FROM "history_sweep_cursors" WHERE "id" = ?`).get('h1:c1') as Row

  it('inserts a first cursor and advances it', async () => {
    await repo.setCursor('h1', 'c1', 'm10', '2026-12-01T10:00:00.000Z')
    expect(read()).toEqual({ lastMessageId: 'm10', lastMessageAt: '2026-12-01T10:00:00.000Z' })
    await repo.setCursor('h1', 'c1', 'm30', '2026-12-01T10:30:00.000Z')
    expect(read().lastMessageId).toBe('m30')
  })

  it('a sweep replayed after a close never moves the cursor back over the close', async () => {
    // The close moves the cursor to M50 while the sweep is drafting…
    await repo.setCursor('h1', 'c1', 'm50', '2026-12-01T10:50:00.000Z')
    // …then the sweep's buffered write, decided at its start, lands with M30.
    await repo.setCursor('h1', 'c1', 'm30', '2026-12-01T10:30:00.000Z')
    expect(read()).toEqual({ lastMessageId: 'm50', lastMessageAt: '2026-12-01T10:50:00.000Z' })
  })
})
