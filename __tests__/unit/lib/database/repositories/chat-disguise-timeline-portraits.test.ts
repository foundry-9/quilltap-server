/**
 * `ChatDisguiseTimelineRepository.findPortraitImageIdsFor` against a real
 * SQLite connection: the portraits the archive prune must keep are those in
 * the snapshots of rows the character wore, or whose disguise came from the
 * character's own store.
 *
 * @jest-environment node
 */

jest.mock('@/lib/logger', () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
}))

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(),
}))

jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: jest.fn(),
}))

import path from 'path'
import { ChatDisguiseTimelineRepository } from '@/lib/database/repositories/chat-disguise-timeline.repository'
import {
  CHAT_DISGUISE_TIMELINE_DDL,
  CHAT_DISGUISE_TIMELINE_INSERT_SQL,
} from '@/lib/database/backends/sqlite/chat-disguise-timeline-ddl'

const { rawQuery } = jest.requireMock('@/lib/database/manager') as { rawQuery: jest.Mock }
const { getRawDatabase } = jest.requireMock('@/lib/database/backends/sqlite/client') as { getRawDatabase: jest.Mock }

// Real binding by absolute root path — a bare require resolves to the mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const CHAT = '33333333-3333-4333-8333-333333333333'
const WEARER = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const VAULT = '44444444-4444-4444-8444-444444444444'
const ELSEWHERE = '55555555-5555-4555-8555-555555555555'

describe('ChatDisguiseTimelineRepository.findPortraitImageIdsFor', () => {
  let db: any
  let entry = 0

  function insert(characterId: string, sourceMountPointId: string | null, portraitImageId: string | null) {
    entry++
    db.prepare(CHAT_DISGUISE_TIMELINE_INSERT_SQL).run(
      `row-${entry}`, CHAT, `seat-${characterId}`, characterId, entry, '2026-01-01T00:00:00.000Z', 'put-on',
      'disguise-1', 'Masked Stranger',
      JSON.stringify({ name: 'Masked Stranger', portraitImageId }),
      'announced', '[]', null, sourceMountPointId, 'Disguises/x.md', null, 'operator', '2026-01-01T00:00:00.000Z',
    )
  }

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY)')
    db.prepare('INSERT INTO "chats" VALUES (?)').run(CHAT)
    for (const statement of CHAT_DISGUISE_TIMELINE_DDL) db.exec(statement)
    rawQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      const stmt = db.prepare(sql)
      return stmt.reader ? stmt.all(...params) : stmt.run(...params)
    })
    getRawDatabase.mockReturnValue(db)
  })

  afterEach(() => db.close())

  it('finds portraits the character wore, and portraits of disguises from the character\'s store', async () => {
    insert(WEARER, ELSEWHERE, 'img-worn')
    insert(OTHER, VAULT, 'img-from-vault')
    insert(OTHER, ELSEWHERE, 'img-unrelated')
    insert(WEARER, VAULT, null)

    const ids = await new ChatDisguiseTimelineRepository().findPortraitImageIdsFor(WEARER, VAULT)

    expect(ids.sort()).toEqual(['img-from-vault', 'img-worn'])
  })
})
