/**
 * What a backup says of a part it could not carry whole. The reads fail as the
 * repositories' do; the whole path is in `unread-rows-backup.integration.test.ts`.
 */

import { BackupReader, ownersOf, type Owners } from '@/lib/backup/backup-reader'
import { PARTS, noLossBecause, type BackupPart } from '@/lib/backup/backup-parts'
import { RETIRED_MAIN_TABLES, WIPE_PLAN } from '@/lib/backup/restore/wipe-plan'
import { BackupGaps } from '@/lib/backup/unread-parts'
import type { EveryRow, SkippedRow } from '@/lib/database/repositories/every-row'
import { RepositoryReadError } from '@/lib/database/repository-errors'
import { databaseUnavailableError, readError, sqliteError } from '../../../helpers/sqlite-fault'

const skipped = (count: number, id: string | null = null): SkippedRow[] =>
  Array.from({ length: count }, () => ({ id, reason: 'invalid', issues: ['name: Required'] }))
const every = <T>(rows: T[], left = 0): EveryRow<T> => ({ rows, skipped: skipped(left) })

let gaps: BackupGaps
let reader: BackupReader
beforeEach(() => {
  gaps = new BackupGaps()
  reader = new BackupReader(gaps)
})

describe('rows', () => {
  it('answers the rows, and says nothing when there is nothing to say', async () => {
    expect(await reader.rows(PARTS.tags, async () => every([1, 2]))).toEqual([1, 2])
    expect(await reader.rows(PARTS.tags, async () => every([]))).toEqual([])
    expect(gaps.manifestFields()).toEqual({})
  })

  it.each([
    [1, '1 memory', /^1 memory did not validate and is not in this backup; .* remove it for good$/],
    [3, '3 memories', /^3 memories did not validate and are not in this backup; .* remove them for good$/],
  ])('counts %i damaged', async (count, contents, sentence) => {
    expect(await reader.rows(PARTS.memories, async () => every(['sound'], count))).toEqual(['sound'])
    expect(gaps.unread).toEqual([{ kind: 'rows', name: 'memories', count, contents }])
    expect(gaps.warnings).toEqual([expect.stringMatching(sentence)])
  })

  it('counts a damaged chat that has no id to name', async () => {
    await reader.rows(PARTS.chats, async () => every([], 1))
    expect(gaps.unread).toEqual([{ kind: 'rows', name: 'chats', count: 1, contents: '1 chat' }])
  })

  it('takes a failed read for a gap, and a mistake in our code for none', async () => {
    expect(await reader.rows(PARTS.tags, async () => { throw readError('tags') })).toEqual([])
    expect(gaps.unread).toEqual([{ kind: 'table', name: 'tags', contents: 'the tags' }])
    const mistake = sqliteError('SQLITE_ERROR', 'no such column: colour')
    await expect(reader.rows(PARTS.tags, async () => { throw mistake })).rejects.toBe(mistake)
  })

  it('says once that a database is closed, whatever is asked of it', async () => {
    const closed = async () => { throw new RepositoryReadError('llm_logs', 'Error reading', { cause: databaseUnavailableError('LLM logs') }) }
    await reader.rows(PARTS.llmLogs, closed)
    await reader.rows(PARTS.logEntries, closed)
    expect(gaps.unread).toEqual([{ kind: 'llm-logs', contents: 'the LLM logs and The Log' }])
  })

  it('only tells of search data', async () => {
    await reader.rows(PARTS.embeddingStatus, async () => every([], 2))
    await reader.rows(PARTS.tfidfVocabularies, async () => { throw readError('tfidf_vocabularies') })
    expect(gaps.unread).toEqual([])
    expect(gaps.warnings).toEqual([expect.stringMatching(/^2 embedding status records .*made again/), expect.stringMatching(/the search vocabularies.*made again/)])
  })
})

describe('what a Replace leaves alone', () => {
  it('goes by the wipe plan, which knows the table of every part', () => {
    const parts: BackupPart[] = Object.values(PARTS)
    const plan = { ...WIPE_PLAN.main, ...WIPE_PLAN.llmLogs }
    expect(parts.filter(({ name }) => !plan[name] || name in RETIRED_MAIN_TABLES)).toEqual([])
    const kept = parts.filter((part) => !part.derived && noLossBecause(part) !== null)
    expect(kept.map(({ name }) => name).sort()).toEqual(['plugin_configs', 'provider_models'])
    expect(kept.every(({ name }) => plan[name].action === 'keep')).toBe(true)
  })

  it('only tells of it', async () => {
    await reader.rows(PARTS.pluginConfigs, async () => every([], 1))
    await reader.rows(PARTS.providerModels, async () => { throw readError('provider_models') })
    expect(gaps.unread).toEqual([])
    expect(gaps.warnings).toEqual([
      '1 plugin configuration did not validate and is not in this backup. Restoring the backup does not remove what is here',
      'Not in this backup, because it could not be read: the saved models of the providers. Restoring the backup does not remove what is here',
    ])
  })
})

const chats = (sound: string[], damaged: string[] = []): Owners => ownersOf(
  { one: 'chat', many: 'chats' },
  { rows: sound.map((id) => ({ id, title: id === 'untitled' ? '' : id.toUpperCase() })), skipped: damaged.flatMap((id) => skipped(1, id)) },
  (chat) => chat.title,
)

describe('rowsHeldBy', () => {
  const rows = [{ chatId: 'a' }, { chatId: 'x' }, { chatId: 'x' }, { chatId: 'y' }, { chatId: 'gone' }]
  const read = (owners: Owners) => reader.rowsHeldBy(PARTS.sceneCloses, owners, (row) => row.chatId, async () => every(rows))

  it('leaves out and counts the rows of damaged owners, and carries the rest', async () => {
    expect(await read(chats(['a'], ['x', 'y', 'empty']))).toEqual([{ chatId: 'a' }, { chatId: 'gone' }])
    expect(gaps.unread).toEqual([
      { kind: 'rows', name: 'chat_scene_closes', count: 3, contents: '3 records of the closed scenes of 2 damaged chats (x, y)' },
    ])
  })

  it('carries every row, and says nothing, when no owner is damaged', async () => {
    expect(await read(chats(['a']))).toEqual(rows)
    expect(gaps.manifestFields()).toEqual({})
  })
})

describe('rowsOf', () => {
  it('answers each owner\'s rows, and names those whose rows failed or are damaged', async () => {
    const rows = await reader.rowsOf(PARTS.messages, chats(['a', 'b', 'untitled']), async (id) => {
      if (id === 'a') throw readError('chat_messages')
      return every([id], id === 'b' ? 2 : 1)
    })
    expect([...rows]).toEqual([['b', ['b']], ['untitled', ['untitled']]])
    expect(gaps.unread.map(({ contents }) => contents)).toEqual(['the messages of the chat “A”', '3 messages of 2 chats (“B”, untitled)'])
  })

  it('counts what hangs on a damaged owner, sound or not, and carries none of it', async () => {
    const rows = await reader.rowsOf(PARTS.messages, chats([], ['x', 'y', 'empty']), async (id) => (id === 'empty' ? every([]) : every([id], 1)))
    expect(rows.size).toBe(0)
    expect(gaps.unread).toEqual([{ kind: 'rows', name: 'chat_messages', count: 4, contents: '4 messages of 2 damaged chats (x, y)' }])
  })

  it('makes one gap of thousands of chats, and names twenty', async () => {
    const ids = Array.from({ length: 3000 }, (_, n) => `c${n}`)
    await reader.rowsOf(PARTS.messages, chats(ids), async () => { throw readError('chat_messages') })
    expect(gaps.unread).toHaveLength(1)
    expect(gaps.unread[0].contents).toMatch(/^the messages of 3000 chats \(“C0”, .*“C19” and 2980 more\)$/)
  })
})
