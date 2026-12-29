/**
 * An update writes the columns its caller named (refactor 5.1, S2.P4).
 *
 * `_update` read the row, laid the patch over it and wrote every column back,
 * so whatever another writer had stored in between was undone. Here the other
 * writer lands inside the update, between its read and its write, and changes
 * every column the update does not name. All of it must stand.
 *
 * The suite walks the repository container: a new repository is covered, or
 * fails here until it is.
 */

import '../../../../helpers/real-instance-mocks'

import type { Database } from 'better-sqlite3'

import { startRealInstance, type RealInstance } from '../../../../helpers/real-instance'
import { rowOf, valueOf } from '../../../../helpers/schema-values'
import { createRepositories } from '@/lib/database/repositories'
import { AbstractBaseRepository } from '@/lib/database/repositories/base.repository'
import { getRepositories } from '@/lib/repositories/factory'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client'
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client'
import { ALL_TABLES } from '@/lib/database/tables'

type Row = Record<string, unknown>
interface Collection { insertOne(row: Row): Promise<unknown>; updateOne(...args: unknown[]): Promise<unknown> }
interface Internals {
  collectionName: string
  dbTarget: 'main' | 'mountIndex' | 'llmLogs'
  getCollection(): Promise<Collection>
  toPersistedRow(row: Row): Row
  _update(id: string, patch: Row): Promise<Row | null>
}

const ID = '33333333-3333-4333-8333-333333333333'
const OTHER_ID = '44444444-4444-4444-8444-444444444444'
const CHAT = '55555555-5555-4555-8555-555555555555'

let instance: RealInstance
const repos = () => getRepositories()
const dbs = (): Record<Internals['dbTarget'], Database> => ({
  main: getRawDatabase()!, mountIndex: getRawMountIndexDatabase()!, llmLogs: getRawLLMLogsDatabase()!,
})
const stored = (db: Database, table: string, id: string) => db.prepare(`SELECT * FROM "${table}" WHERE "id" = ?`).get(id) as Row
const store = (db: Database, table: string, id: string, columns: Row) => {
  const names = Object.keys(columns)
  db.prepare(`UPDATE "${table}" SET ${names.map((name) => `"${name}" = ?`).join(', ')} WHERE "id" = ?`)
    .run(...names.map((name) => columns[name]), id)
}

/**
 * Run `other` just before the next write made through the collection that
 * `holder[opener]` answers: after the update's read, whatever it did between.
 */
function beforeItsWrite(holder: unknown, other: () => unknown, opener = 'getCollection'): void {
  const openers = holder as Record<string, () => Promise<Collection>>
  const open = openers[opener].bind(holder)
  let waiting = true
  jest.spyOn(openers, opener).mockImplementation(async () => {
    const collection = await open()
    const write = collection.updateOne.bind(collection)
    collection.updateOne = async (...args) => {
      if (waiting) {
        waiting = false
        await other()
      }
      return write(...args)
    }
    return collection
  })
}

beforeAll(async () => {
  instance = await startRealInstance('qt-named-columns', { template: true })
  // The rows are made from their schemas and point at nothing.
  for (const db of Object.values(dbs())) db.pragma('foreign_keys = OFF')
}, 240_000)
afterEach(() => { jest.restoreAllMocks() })
afterAll(async () => { await instance?.stop() })

/** In the container without the base class, and how each changes a row. */
const NO_BASE_UPDATE: Readonly<Record<string, string>> = {
  wardrobe: 'its items are files, not rows',
  docMountBlobs: 'SQL that names its columns',
  docMountLinkAliases: 'rows are added, and replaced whole by a restore',
  docMountLinkMeta: 'SQL that names its columns',
  wardrobeHistory: 'a ledger: rows are added, and replaced whole by a restore',
  avatarTimeline: 'a ledger: rows are added, and replaced whole by a restore',
  disguiseTimeline: 'a ledger: rows are added, and replaced whole by a restore',
  heldMail: 'rows are added and removed, and replaced whole by a restore',
}

const names = Object.keys(createRepositories()).filter((name) => !(name in NO_BASE_UPDATE))

it.each(Object.keys(NO_BASE_UPDATE))('%s still has no base update', (name) => {
  expect((repos() as unknown as Record<string, unknown>)[name]).not.toBeInstanceOf(AbstractBaseRepository)
})

/** Kept by `_update` whatever the patch says, so no column of a caller's. */
const KEPT = ['id', 'createdAt']

describe.each(names)('%s', (name) => {
  const repository = () => (repos() as unknown as Record<string, unknown>)[name]
  const internals = () => repository() as Internals

  async function arrange() {
    expect(repository()).toBeInstanceOf(AbstractBaseRepository)
    const { collectionName: table, dbTarget } = internals()
    const definition = ALL_TABLES.find((each) => each.name === table)!
    if (definition.kind !== 'schema') throw new Error(`${table} has no schema`)
    const db = dbs()[dbTarget]
    const schema = definition.schema
    const collection = await internals().getCollection()
    // How the other writer's values are stored is read off a row that has them.
    db.prepare(`DELETE FROM "${table}"`).run()
    await collection.insertOne(internals().toPersistedRow({ ...rowOf(schema, 1), id: OTHER_ID }))
    const theirs = stored(db, table, OTHER_ID)
    db.prepare(`DELETE FROM "${table}"`).run()
    await collection.insertOne(internals().toPersistedRow({ ...rowOf(schema, 0), id: ID }))
    const columns = Object.keys(schema.shape).filter((column) => !KEPT.includes(column))
    return { db, table, schema, theirs, columns }
  }

  it.each(['first', 'last'] as const)('keeps what another writer stored during the update, when the patch names the %s column', async (which) => {
    const { db, table, schema, theirs, columns } = await arrange()
    const mine = columns.filter((column) => column !== 'updatedAt').at(which === 'first' ? 0 : -1)!
    const before = stored(db, table, ID)
    const others = columns.filter((column) => column !== mine && (column !== 'updatedAt' || name === 'chats'))
    const theirWrite = Object.fromEntries(others.map((column) => [column, theirs[column]]))
    beforeItsWrite(repository(), () => store(db, table, ID, theirWrite))

    expect(await internals()._update(ID, { [mine]: valueOf(schema.shape[mine] as never, 1) })).not.toBeNull()

    const after = stored(db, table, ID)
    expect(Object.fromEntries(others.map((column) => [column, after[column]]))).toEqual(theirWrite)
    expect(after[mine]).toEqual(theirs[mine])
    expect(after.createdAt).toEqual(before.createdAt)
  })

  it('leaves every column it does not name as it was, to the byte', async () => {
    const { db, table, schema, columns } = await arrange()
    const mine = columns.find((column) => column !== 'updatedAt')!
    const before = stored(db, table, ID)
    await internals()._update(ID, { [mine]: valueOf(schema.shape[mine] as never, 1) })
    const { [mine]: _named, updatedAt: _date, ...rest } = before
    expect(stored(db, table, ID)).toMatchObject(rest)
  })
})

const fresh = (() => { let made = 0; return (word: string) => `${word} ${++made}` })()
const makeCharacter = async () => (await repos().characters.create({ name: fresh('Ottoline'), description: 'Keeps the lamps.' } as never)).id
const mainRow = (table: string, id: string) => stored(dbs().main, table, id)
const overridesOf = (id: string) => JSON.parse(mainRow('characters', id).avatarOverrides as string) as unknown

describe('L041: a save of a character, a project or a group, and a change made during its store writes', () => {
  const avatar = { chatId: CHAT, imageId: OTHER_ID }

  it('a chat avatar set by another request while the save runs stands', async () => {
    const id = await makeCharacter()
    const landed = new Promise<boolean>((resolve, reject) => {
      setImmediate(() => { repos().characters.setChatAvatarOverride(id, CHAT, OTHER_ID).then(resolve, reject) })
    })
    await repos().characters.update(id, { description: 'Keeps the lamps lit.', isFavorite: true })
    expect(await landed).toBe(true)
    expect(overridesOf(id)).toEqual([avatar])
    expect(mainRow('characters', id).isFavorite).toBe(1)
  })

  it('a chat avatar set in the same turn of the event loop stands', async () => {
    const id = await makeCharacter()
    await Promise.all([
      repos().characters.update(id, { description: 'Keeps the lamps lit.', isFavorite: true }),
      repos().characters.setChatAvatarOverride(id, CHAT, OTHER_ID),
    ])
    expect(overridesOf(id)).toEqual([avatar])
    expect(mainRow('characters', id).isFavorite).toBe(1)
  })

  it('a chat avatar set between the store write and the row write stands', async () => {
    const id = await makeCharacter()
    const links = repos().docMountFileLinks
    const link = links.linkDocumentContent.bind(links)
    jest.spyOn(links, 'linkDocumentContent').mockImplementationOnce((async (input: never) => {
      const linked = await link(input)
      await repos().characters.setChatAvatarOverride(id, CHAT, OTHER_ID)
      return linked
    }) as never)
    await repos().characters.update(id, { description: 'Keeps the lamps lit.', isFavorite: true })
    expect(overridesOf(id)).toEqual([avatar])
  })

  it.each(['projects', 'groups'] as const)('%s: a store pointer written during the save stands', async (kind) => {
    const { id } = await repos()[kind].create({ name: fresh('Voyage'), description: 'As it was.' } as never)
    beforeItsWrite(repos()[kind], () => store(dbs().main, kind, id, { officialMountPointId: OTHER_ID }))
    // The answer is overlaid from the pointer the save read; only the row is looked at.
    await repos()[kind].update(id, { name: fresh('Voyage'), description: 'Changed.' } as never)
    expect(mainRow(kind, id).officialMountPointId).toBe(OTHER_ID)
  })
})

describe('the writers with a table and no base update of their own', () => {
  it('an API key keeps the value stored while its use was being recorded', async () => {
    const connections = repos().connections
    const { id } = await connections.createApiKey({ label: 'Old', provider: 'OPENAI', key_value: 'not-a-key', isActive: true } as never)
    beforeItsWrite(
      connections,
      () => store(dbs().main, 'api_keys', id, { key_value: 'not-a-key-either', label: 'New', isActive: 0 }),
      'getApiKeysCollection',
    )
    expect(await connections.recordApiKeyUsage(id)).toMatchObject({ id, lastUsed: expect.any(String) })
    expect(mainRow('api_keys', id)).toMatchObject({ key_value: 'not-a-key-either', label: 'New', isActive: 0, lastUsed: expect.any(String) })
  })

  it('a message keeps the text edited while its flags were being written', async () => {
    const chats = repos().chats
    const chatId = (await chats.create({ title: 'The pier', participants: [], tags: [] } as never)).id
    const id = crypto.randomUUID()
    await chats.addMessage(chatId, { id, type: 'message', role: 'USER', content: 'The pier is long.', attachments: [], createdAt: '2026-01-01T00:00:00.000Z' } as never)
    const { ctx } = (chats as unknown as { messagesOps: { ctx: unknown } }).messagesOps
    beforeItsWrite(
      ctx,
      () => store(dbs().main, 'chat_messages', id, { content: 'The pier is longer.', attachments: JSON.stringify([OTHER_ID]) }),
      'getMessagesCollection',
    )
    expect(await chats.updateMessage(chatId, id, { swipeGroupId: OTHER_ID, swipeIndex: 0 } as never)).not.toBeNull()
    expect(await chats.findMessage(chatId, id)).toMatchObject({
      content: 'The pier is longer.', attachments: [OTHER_ID], swipeGroupId: OTHER_ID, swipeIndex: 0,
    })
  })
})

describe('a file replaced while its text length was being written', () => {
  it('keeps the new file', async () => {
    const links = repos().docMountFileLinks
    const db = dbs().mountIndex
    const { id: mountPointId } = await repos().docMountPoints.create({ name: fresh('Shelf'), mountType: 'database' } as never)
    const { writeDatabaseDocument } = await import('@/lib/mount-index/database-store')
    await writeDatabaseDocument(mountPointId, 'Letter.md', 'The old letter.')
    const link = (await links.findByMountPointAndPath(mountPointId, 'Letter.md'))!
    beforeItsWrite(links, () => writeDatabaseDocument(mountPointId, 'Letter.md', 'The new letter.'))
    await links.update(link.id, { plainTextLength: 15 })
    const after = stored(db, 'doc_mount_file_links', link.id)
    expect(after.fileId).not.toBe(link.fileId)
    expect((await repos().docMountDocuments.findByMountPointAndPath(mountPointId, 'Letter.md'))?.content).toBe('The new letter.')
  })
})

describe('what a patch names', () => {
  it('a field named with no value is cleared, and one with a default takes it', async () => {
    const { id } = await repos().chats.create({ title: 'The lock', participants: [], tags: [OTHER_ID], contextSummary: 'So far.' } as never)
    await repos().chats.update(id, { contextSummary: undefined, tags: undefined })
    expect(mainRow('chats', id)).toMatchObject({ contextSummary: null, tags: '[]' })
  })

  it('the id, the creation date and a key the schema does not know are not written', async () => {
    const { id } = await repos().chats.create({ title: 'The lock', participants: [], tags: [] } as never)
    const before = mainRow('chats', id)
    await repos().chats.update(id, { id: OTHER_ID, createdAt: '2020-01-01T00:00:00.000Z', lanterns: 4, title: 'The weir' } as never)
    expect(mainRow('chats', id)).toEqual({ ...before, title: 'The weir' })
  })

  it('a patch that names nothing writes nothing to a chat', async () => {
    const { id } = await repos().chats.create({ title: 'The lock', participants: [], tags: [] } as never)
    const before = mainRow('chats', id)
    beforeItsWrite(repos().chats, () => { throw new Error('nothing was to be written') })
    expect(await repos().chats.update(id, {})).toMatchObject({ id, title: 'The lock' })
    expect(mainRow('chats', id)).toEqual(before)
  })

  it('a list that is damaged in the file is not emptied by an edit of another field', async () => {
    const { id } = await repos().chats.create({ title: 'The lock', participants: [], tags: [OTHER_ID] } as never)
    store(dbs().main, 'chats', id, { tags: `["${OTHER_ID}"` })
    await repos().chats.update(id, { title: 'The weir' })
    expect(mainRow('chats', id)).toMatchObject({ title: 'The weir', tags: `["${OTHER_ID}"` })
  })
})
