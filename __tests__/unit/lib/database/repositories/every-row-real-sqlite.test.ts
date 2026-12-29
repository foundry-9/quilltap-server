/**
 * Every row, and what was skipped (refactor 5.1, S1.P10).
 *
 * A list leaves out a row it cannot use. `readEvery` and its kin answer the
 * same rows and name the ones left out, and a read that fails is an error and
 * never "nothing there".
 *
 * On a real instance: a damaged row is damaged in the file, and a broken table
 * is a real SQLITE_CORRUPT.
 */

import '../../../../helpers/real-instance-mocks'

import { startRealInstance, type RealInstance } from '../../../../helpers/real-instance'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client'
import { logger } from '@/lib/logger'
import { writeDatabaseDocument } from '@/lib/mount-index/database-store'
import { getRepositories } from '@/lib/repositories/factory'

let instance: RealInstance
const repos = () => getRepositories()
const NOW = '2026-01-01T00:00:00.000Z'

beforeAll(async () => { instance = await startRealInstance('qt-every-row', { template: true }) }, 240_000)
afterAll(async () => { await instance?.stop() })
beforeEach(() => jest.clearAllMocks())

const damage = (table: string, id: string, column: string, value: unknown) => {
  const db = table.startsWith('doc_mount') ? getRawMountIndexDatabase()! : getRawDatabase()!
  expect(db.prepare(`UPDATE "${table}" SET "${column}" = ? WHERE id = ?`).run(value, id).changes).toBe(1)
}
const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((row) => row.id)
const invalid = (id: string, field: string) => ({ id, reason: 'invalid', issues: [expect.stringContaining(`${field}: `)] })

const tag = async (name: string) =>
  (await repos().tags.create({ name, nameLower: name.toLowerCase(), quickHide: false } as never)).id
const chat = async () => (await repos().chats.create({
  title: 'The fair', tags: [], contextSummary: null,
  participants: [{ id: crypto.randomUUID(), type: 'CHARACTER', characterId: crypto.randomUUID(), controlledBy: 'llm', displayOrder: 0, isActive: true, createdAt: NOW, updatedAt: NOW }],
} as never)).id
const line = async (chatId: string, minute: number) => {
  const id = crypto.randomUUID()
  await repos().chats.addMessage(chatId, {
    type: 'message', id, role: 'USER', content: `Line ${minute}`, attachments: [], createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
  } as never)
  return id
}

describe('readEvery', () => {
  it('answers the rows of a table and names the one that does not validate', async () => {
    const sound = await tag('Harbor')
    const damaged = await tag('Lantern')
    damage('tags', damaged, 'visualStyle', '{"foregroundColor":"mauve"}')

    const every = await repos().tags.readEvery()

    expect(ids(every.rows)).toContain(sound)
    expect(ids(every.rows)).not.toContain(damaged)
    expect(every.skipped).toEqual([{ id: damaged, reason: 'invalid', issues: [expect.stringContaining('visualStyle')] }])
    // What is stored is never in what is said about it.
    expect(JSON.stringify(every.skipped)).not.toContain('mauve')
  })

  it('answers nothing and skips nothing for an empty table', async () => {
    expect(await repos().textReplacementRules.readEvery()).toEqual({ rows: [], skipped: [] })
  })

  it('decodes what the finders of the repository decode', async () => {
    const { id } = await repos().roleplayTemplates.create({
      name: 'Bracketed', systemPrompt: 'Write well.', isBuiltIn: false, narrationDelimiters: ['[', ']'],
    } as never)
    const holder = await repos().characters.create({ name: 'Ottoline', description: 'Keeps the light.' } as never)
    const data = await repos().characterPluginData.create({ characterId: holder.id, pluginName: 'weather', data: { wind: 4 } } as never)

    expect((await repos().roleplayTemplates.readEvery()).rows.find((row) => row.id === id)?.narrationDelimiters).toEqual(['[', ']'])
    expect((await repos().characterPluginData.readEvery()).rows.find((row) => row.id === data.id)?.data).toEqual({ wind: 4 })
  })

  it.each(['project', 'group', 'character'] as const)('names a %s whose store cannot be read, and one whose row is damaged', async (kind) => {
    const repository = { project: repos().projects, group: repos().groups, character: repos().characters }[kind]
    const make = async (name: string) => (await repository.create({ name, description: 'As it was.' } as never)) as {
      id: string; officialMountPointId?: string | null; characterDocumentMountPointId?: string | null
    }
    const sound = await make('Sound')
    const storeless = await make('Storeless')
    const damaged = await make('Damaged')
    const store = (storeless.officialMountPointId ?? storeless.characterDocumentMountPointId)!
    if (kind === 'character') {
      getRawMountIndexDatabase()!.prepare(`DELETE FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = 'properties.json'`).run(store)
    } else {
      await writeDatabaseDocument(store, 'properties.json', '{"private words')
    }
    damage(`${kind}s`, damaged.id, 'createdAt', 'last Tuesday')

    const every = await repository.readEvery()
    const raw = await repository.readEveryRaw()

    expect(ids(every.rows)).toContain(sound.id)
    expect(every.rows.find((row) => row.id === sound.id)?.description).toBe('As it was.')
    expect(every.skipped).toEqual([
      invalid(damaged.id, 'createdAt'),
      { id: storeless.id, reason: 'store-unreadable', issues: [expect.stringContaining('_UNAVAILABLE')] },
    ])
    expect(JSON.stringify(every.skipped)).not.toContain('private words')
    // The slim rows need no store.
    expect(ids(raw.rows)).toEqual(expect.arrayContaining([sound.id, storeless.id]))
    expect(raw.skipped).toEqual([invalid(damaged.id, 'createdAt')])
  })
})

describe('the parts of a table', () => {
  it('a transcript, in its order, with the line that does not validate', async () => {
    const chatId = await chat()
    const first = await line(chatId, 1)
    const damaged = await line(chatId, 2)
    const last = await line(chatId, 3)
    await line(await chat(), 1)
    damage('chat_messages', damaged, 'role', 'NOBODY')

    const every = await repos().chats.readEveryEvent(chatId)

    expect(ids(every.rows)).toEqual([first, last])
    expect(every.skipped).toEqual([expect.objectContaining({ id: damaged, reason: 'invalid' })])
  })

  it('the memories of one character', async () => {
    const characterId = crypto.randomUUID()
    const memory = async (holder: string) => (await repos().memories.create({ characterId: holder, content: 'The pier is long.', summary: 'Long pier.', importance: 0.5 } as never)).id
    const sound = await memory(characterId)
    const damaged = await memory(characterId)
    damage('memories', await memory(crypto.randomUUID()), 'importance', 7)
    damage('memories', damaged, 'importance', 7)

    const every = await repos().memories.readEveryOfCharacter(characterId)

    expect(ids(every.rows)).toEqual([sound])
    expect(every.skipped).toEqual([invalid(damaged, 'importance')])
  })

  it('the API keys, and no key is in what is said of a damaged one', async () => {
    const make = async (label: string) => (await repos().connections.createApiKey({ label, provider: 'OPENAI', key_value: `sk-${label}`, isActive: true } as never)).id
    const sound = await make('desk')
    const damaged = await make('attic')
    damage('api_keys', damaged, 'createdAt', 'last Tuesday')

    const every = await repos().connections.readEveryApiKey()

    expect(ids(every.rows)).toEqual([sound])
    expect(every.skipped).toEqual([invalid(damaged, 'createdAt')])
    expect(JSON.stringify(every.skipped)).not.toContain('sk-attic')
  })

  it('the held letters', async () => {
    const letter = (id: string) => ({
      id, disguiseId: 'd-1', disguiseName: 'The Grey Pilgrim', fromName: 'Ottoline', fromPostalId: 'o-1', sentAt: NOW, body: 'Meet me.', inReplyTo: null, createdAt: NOW,
    })
    const [sound, damaged] = [crypto.randomUUID(), crypto.randomUUID()]
    await repos().heldMail.addHeld(letter(sound) as never)
    await repos().heldMail.addHeld(letter(damaged) as never)
    damage('held_mail', damaged, 'body', Buffer.from([1]))

    const every = await repos().heldMail.readEvery()

    expect(ids(every.rows)).toEqual([sound])
    expect(every.skipped).toEqual([invalid(damaged, 'body')])
  })

  it('the enabled stores, with the id of a damaged one', async () => {
    const make = async (name: string, enabled: boolean) => (await repos().docMountPoints.create({
      name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled,
      lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
      fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
    } as never)).id
    const sound = await make('Lantern Papers', true)
    const damaged = await make('Broken Ledger', true)
    const closed = await make('Closed Ledger', false)
    damage('doc_mount_points', damaged, 'mountType', 'gaslight')
    damage('doc_mount_points', closed, 'mountType', 'gaslight')

    const { stores, unread } = await repos().docMountPoints.findEnabledWithUnread()

    expect(ids(stores)).toContain(sound)
    expect(ids(stores)).not.toContain(damaged)
    expect(unread).toEqual([damaged])
    expect(ids(await repos().docMountPoints.findEnabled())).toEqual(ids(stores))
  })
})

describe('a read that fails', () => {
  it.each([
    ['tags', () => repos().tags.readEvery()],
    ['projects', () => repos().projects.readEvery()],
    ['projects', () => repos().projects.readEveryRaw()],
    ['characters', () => repos().characters.findStorePointers()],
    ['memories', () => repos().memories.findDistinctCharacterIds()],
    ['doc_mount_points', () => repos().docMountPoints.readEvery()],
    ['chat_messages', () => repos().chats.readEveryEvent(crypto.randomUUID())],
    ['memories', () => repos().memories.readEveryOfCharacter(crypto.randomUUID())],
    ['conversation_chunks', () => repos().conversationChunks.readEveryOfChat(crypto.randomUUID())],
    ['doc_mount_chunks', () => repos().docMountChunks.readEveryOfMountPoint(crypto.randomUUID())],
    ['held_mail', () => repos().heldMail.readEvery()],
    ['chat_disguise_timeline', () => repos().disguiseTimeline.readEvery()],
    ['api_keys', () => repos().connections.readEveryApiKey()],
  ])('of %s rejects', async (table, read) => {
    const mend = instance.breakTable(table)
    try {
      await expect(read()).rejects.toMatchObject({ code: 'READ_FAILED' })
    } finally {
      mend()
    }
  })
})

describe('the log', () => {
  it('has one warning for a list, with the count and at most twenty ids', async () => {
    for (let i = 0; i < 23; i++) damage('tags', await tag(`Odd ${i}`), 'visualStyle', '{"foregroundColor":"mauve"}')
    jest.clearAllMocks()

    const listed = await repos().tags.findAll()

    expect(listed.length).toBeGreaterThan(0)
    const warned = (logger.warn as jest.Mock).mock.calls
    expect(warned).toHaveLength(1)
    const [, context] = warned[0]
    expect(context).toMatchObject({ collection: 'tags' })
    expect(context.skipped).toBeGreaterThanOrEqual(23)
    expect(context.ids).toHaveLength(20)
    expect(logger.error).not.toHaveBeenCalled()
    expect(JSON.stringify(warned)).not.toContain('mauve')
  })
})
