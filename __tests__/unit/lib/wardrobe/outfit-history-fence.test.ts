/**
 * The outfit history's fences.
 *
 * - `chat_wardrobe_history` DDL is spelled only by its DDL module.
 * - The only runtime writer is `wardrobeHistory.settle`; `upsertRows` is for
 *   restore and import only.
 * - `settle` is classified as a write, so the job child buffers it.
 * - The per-turn wardrobe containers are made only by
 *   `newWardrobeTurnContainers`, so no orchestrator forgets the history map.
 */

import { classifyRepositoryMethod } from '@/lib/repositories/method-classification'

import { defineFence } from '../../../helpers/fence'

const SOURCE = ['lib', 'server', 'migrations', 'web/src'] as const
const DDL = 'lib/database/backends/sqlite/chat-wardrobe-history-ddl.ts'

defineFence({
  name: 'the chat_wardrobe_history table',
  door: 'the DDL module (chat-wardrobe-history-ddl.ts)',
  roots: SOURCE,
  sees: [DDL, 'server/main.ts'],
  find: /CREATE (?:TABLE|UNIQUE INDEX|INDEX)[^`]*chat_wardrobe_history/,
  allowed: { [DDL]: { reason: 'the one spelling of the table', matches: 3 } },
  catches: [
    'db.exec(`CREATE TABLE IF NOT EXISTS "chat_wardrobe_history" ("id" TEXT)`)',
    'db.exec(`CREATE INDEX "i" ON "chat_wardrobe_history" ("chatId")`)',
  ],
  passes: [
    'db.exec(`CREATE TABLE "chat_avatar_timeline" ("id" TEXT)`)',
    'db.exec(`SELECT * FROM "chat_wardrobe_history"`)',
  ],
})

defineFence({
  name: 'chat_wardrobe_history rows written by hand',
  door: 'the wardrobeHistory repository',
  roots: SOURCE,
  sees: [DDL, 'server/main.ts'],
  find: /(?:INSERT INTO|UPDATE|DELETE FROM)\s+"?chat_wardrobe_history/,
  allowed: { [DDL]: { reason: 'holds the shared insert statement', matches: 1 } },
  catches: [
    'db.prepare(`INSERT INTO "chat_wardrobe_history" ("id") VALUES (?)`)',
    "db.exec('DELETE FROM chat_wardrobe_history')",
  ],
  passes: ['db.prepare(`SELECT * FROM "chat_wardrobe_history"`)'],
})

defineFence({
  name: 'wardrobeHistory.upsertRows',
  door: 'wardrobeHistory.settle: upsertRows is for restore and import',
  roots: SOURCE,
  sees: ['lib/backup/restore/restore.ts', 'server/main.ts'],
  find: /wardrobeHistory\.upsertRows\(/,
  allowed: {
    'lib/backup/restore/restore.ts': { reason: 'a restore puts the rows back', matches: 1 },
    'lib/import/quilltap-import/import-wardrobe-history.ts': { reason: 'an import puts the rows back', matches: 1 },
  },
  catches: ['await repos.wardrobeHistory.upsertRows(rows)'],
  passes: [
    'await repos.wardrobeHistory.settle(chatId, characterId, entry)',
    'await repos.avatarTimeline.upsertRows(rows)',
  ],
})

defineFence({
  name: 'the wardrobe containers of a turn',
  door: 'newWardrobeTurnContainers (lib/wardrobe/turn-containers.ts)',
  roots: SOURCE,
  sees: ['lib/wardrobe/turn-containers.ts', 'server/main.ts'],
  find: /pendingWardrobeAnnouncements:\s*new Set/,
  allowed: { 'lib/wardrobe/turn-containers.ts': { reason: 'the door itself, makes them all', matches: 1 } },
  catches: ['const context = { pendingWardrobeAnnouncements: new Set<string>() }'],
  passes: ['const context = { ...newWardrobeTurnContainers() }'],
})

it('settle is classified as a write', () => {
  expect(classifyRepositoryMethod('wardrobeHistory', 'settle')).toBe('write')
})
