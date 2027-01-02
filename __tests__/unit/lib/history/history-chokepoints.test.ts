/**
 * The running history and scene closing keep three doors
 * (docs/developer/features/complete/scene-closing-and-history.md):
 *
 *  - only `lib/history/` and `lib/scene-close/` write the three history
 *    tables (backup restore writes rows back, `deleteStoreOwner` deletes them
 *    with their project or group, and the repositories are the tables' own code);
 *  - only `lib/scene-close/` writes the close ledger (restore and import put
 *    rows back);
 *  - on the prompt path, only the standing-facts module reads `standing.md`.
 */

import { defineFence } from '../../../helpers/fence'

const SOURCE = ['lib', 'server', 'web/src'] as const
const WRITE = '(?:create|update|delete|set|mark|upsert|clear)[A-Za-z]*\\('

defineFence({
  name: 'writes of the history tables',
  door: 'lib/history/ or lib/scene-close/',
  roots: SOURCE,
  exclude: ['lib/history', 'lib/scene-close', 'lib/database/repositories'],
  sees: ['lib/backup/restore/restore.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: [
    new RegExp(`\\.(?:histories|historyFilings|historySweepCursors)\\.${WRITE}`),
    /\btable\((?:histories|historyFilings|historySweepCursors)\)\s*\.(?:insert|update|increment|delete)/,
  ],
  allowed: {
    'lib/projects/delete-owner.ts': { reason: 'a history goes with its project or group, in one transaction', matches: 3 },
    'lib/backup/restore/restore.ts': { reason: 'a restore puts the rows back', matches: 3 },
  },
  catches: [
    'await repos.histories.update(id, patch)',
    "await repos.historyFilings.markSettled(id, 'accepted', now)",
    'await repos.historySweepCursors.setCursor(id, chatId, messageId, at)',
    'tx.table(historyFilings).deleteWhere({ historyId })',
  ],
  passes: ['await repos.histories.findById(id)', 'tx.table(histories).select({ ownerId })', 'await setHistoryMode(id, mode)'],
})

defineFence({
  name: 'writes of the scene-close ledger',
  door: 'lib/scene-close/',
  roots: SOURCE,
  exclude: ['lib/scene-close', 'lib/database/repositories'],
  sees: [
    'lib/backup/restore/restore.ts',
    'lib/import/quilltap-import/import-chat-sidecars.ts',
    'server/main.ts',
    'web/src/app/app.ts',
  ],
  find: new RegExp(`\\.chatSceneCloses\\.${WRITE}`),
  allowed: {
    'lib/backup/restore/restore.ts': { reason: 'a restore puts the rows back', matches: 1 },
    'lib/import/quilltap-import/import-chat-sidecars.ts': { reason: 'an import puts the rows back', matches: 1 },
  },
  catches: ['await repos.chatSceneCloses.create(row)', 'await repos.chatSceneCloses.delete(id)'],
  passes: ['await repos.chatSceneCloses.findLatest(chatId)'],
})

defineFence({
  name: 'standing.md on the prompt path',
  door: 'the standing-facts module (lib/chat/context/standing-facts.ts)',
  roots: ['lib/chat', 'lib/services', 'lib/memory'],
  sees: ['lib/chat/context/standing-facts.ts'],
  find: /HISTORY_STANDING_PATH|standing\.md/,
  allowed: { 'lib/chat/context/standing-facts.ts': 'the door itself, the only reader' },
  catches: [
    'await readHistoryDocument(mountPointId, HISTORY_STANDING_PATH)',
    "await readDocument(mountPointId, 'Knowledge/History/standing.md')",
  ],
  passes: ['const facts = await loadStandingFacts(chat)'],
})
