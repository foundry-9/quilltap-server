/**
 * An update that cannot be made says so (refactor 5.1, S1.P11).
 *
 * The stored row is read unvalidated and the merged row must be valid. An
 * update used to find its row through `findById`, which answers null for a
 * failed read and for a damaged row alike, so the edit was dropped and the
 * caller was told that there was no such row, or nothing at all. A patch that
 * would have mended the row never reached it either.
 *
 * On a real instance: a broken table is a real SQLITE_CORRUPT, and a damaged
 * row is damaged in the file.
 */

import '../../../../helpers/real-instance-mocks'

import { startRealInstance, type RealInstance } from '../../../../helpers/real-instance'
import { getRepositories } from '@/lib/repositories/factory'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client'
import { readDatabaseDocumentIfExists } from '@/lib/mount-index/database-store'

const NOWHERE = '99999999-9999-4999-8999-999999999999'
const CHAT = '88888888-8888-4888-8888-888888888888'

let instance: RealInstance
const repos = () => getRepositories()

beforeAll(async () => {
  instance = await startRealInstance('qt-update-unreadable', { template: true })
}, 240_000)
afterAll(async () => { await instance?.stop() })

type Row = Record<string, unknown>
const dbOf = (table: string) => (table.startsWith('doc_mount') ? getRawMountIndexDatabase()! : getRawDatabase()!)
const rowOf = (table: string, id: string) => dbOf(table).prepare(`SELECT * FROM "${table}" WHERE id = ?`).get(id) as Row
const damage = (table: string, id: string, column: string, value: unknown) =>
  dbOf(table).prepare(`UPDATE "${table}" SET "${column}" = ? WHERE id = ?`).run(value, id)

let made = 0
const fresh = (word: string) => `${word} ${++made}`

interface Kind {
  what: string
  table: string
  make: () => Promise<string>
  update: (id: string, patch: Row) => Promise<unknown>
  /** A stored value the schema refuses. */
  damaged: [column: string, value: unknown]
  /** A patch that replaces it. */
  repair: Row
  /** A patch to another field. */
  other: Row
  /** A patch the schema refuses. */
  refused: Row
}

const KINDS: Kind[] = [
  {
    what: 'a tag',
    table: 'tags',
    make: async () => (await repos().tags.create({ name: fresh('Tag'), nameLower: fresh('tag'), quickHide: false } as never)).id,
    update: (id, patch) => repos().tags.update(id, patch as never),
    damaged: ['visualStyle', '{"foregroundColor":"mauve"}'],
    repair: { visualStyle: null },
    other: { quickHide: true },
    refused: { quickHide: 'often' },
  },
  {
    what: 'a group, whose content is in its store',
    table: 'groups',
    make: async () => (await repos().groups.create({ name: fresh('Guild'), description: 'As it was.' } as never)).id,
    update: (id, patch) => repos().groups.update(id, patch as never),
    damaged: ['name', ''],
    repair: { name: 'The Lamplighters' },
    other: { description: 'Changed.' },
    refused: { name: '' },
  },
  {
    what: 'a project, whose content is in its store',
    table: 'projects',
    make: async () => (await repos().projects.create({ name: fresh('Voyage'), description: 'As it was.' } as never)).id,
    update: (id, patch) => repos().projects.update(id, patch as never),
    damaged: ['name', ''],
    repair: { name: 'The Long Voyage' },
    other: { description: 'Changed.' },
    refused: { name: '' },
  },
  {
    what: 'a character, whose content is in its vault',
    table: 'characters',
    make: async () => (await repos().characters.create({ name: fresh('Ottoline'), description: 'As it was.' } as never)).id,
    update: (id, patch) => repos().characters.update(id, patch as never),
    damaged: ['controlledBy', 'nobody'],
    repair: { controlledBy: 'user' },
    other: { description: 'Changed.' },
    refused: { controlledBy: 'nobody' },
  },
  {
    what: 'a roleplay template',
    table: 'roleplay_templates',
    make: async () => (await repos().roleplayTemplates.create({
      name: fresh('Bracketed'), systemPrompt: 'Write well.', isBuiltIn: false, narrationDelimiters: ['[', ']'],
    } as never)).id,
    update: (id, patch) => repos().roleplayTemplates.update(id, patch as never),
    damaged: ['renderingPatterns', '[{"pattern":"","className":"qt-chat-ooc"}]'],
    repair: { renderingPatterns: [] },
    other: { description: 'Changed.' },
    refused: { systemPrompt: '' },
  },
  {
    what: 'a prompt template',
    table: 'prompt_templates',
    make: async () => (await repos().promptTemplates.create({ name: fresh('Prompt'), content: 'Be kind.', isBuiltIn: false, tags: [] } as never)).id,
    update: (id, patch) => repos().promptTemplates.update(id, patch as never),
    damaged: ['content', ''],
    repair: { content: 'Be kind again.' },
    other: { description: 'Changed.' },
    refused: { content: '' },
  },
  {
    what: 'a connection profile',
    table: 'connection_profiles',
    make: async () => (await repos().connections.create({ name: fresh('Profile'), provider: 'OLLAMA', modelName: 'm', parameters: {} } as never)).id,
    update: (id, patch) => repos().connections.update(id, patch as never),
    damaged: ['transport', 'pigeon'],
    repair: { transport: 'api' },
    other: { parameters: { temperature: 0.4 } },
    refused: { transport: 'pigeon' },
  },
  {
    what: 'an open document',
    table: 'chat_documents',
    make: async () => (await repos().chatDocuments.create({ chatId: CHAT, filePath: `${fresh('Notes')}.md`, scope: 'project' } as never)).id,
    update: (id, patch) => repos().chatDocuments.update(id, patch as never),
    damaged: ['scope', 'attic'],
    repair: { scope: 'general' },
    other: { filePath: 'Elsewhere.md' },
    refused: { scope: 'attic' },
  },
  {
    what: 'a text replacement rule',
    table: 'text_replacement_rules',
    make: async () => (await repos().textReplacementRules.create({ fromText: fresh('teh'), toText: 'the', caseSensitive: false, enabled: true, sortOrder: 0 } as never)).id,
    update: (id, patch) => repos().textReplacementRules.update(id, patch as never),
    damaged: ['toText', ''],
    repair: { toText: 'the' },
    other: { enabled: false },
    refused: { toText: '' },
  },
  {
    what: 'a document store',
    table: 'doc_mount_points',
    make: async () => (await repos().docMountPoints.create({ name: fresh('Shelf'), mountType: 'database' } as never)).id,
    update: (id, patch) => repos().docMountPoints.update(id, patch as never),
    damaged: ['storeType', 'cellar'],
    repair: { storeType: 'documents' },
    other: { name: 'Another Shelf', enabled: false },
    refused: { storeType: 'cellar' },
  },
  {
    what: 'a memory',
    table: 'memories',
    make: async () => (await repos().memories.create({ characterId: CHAT, content: 'The pier is long.', summary: 'Long pier.', importance: 0.5 } as never)).id,
    update: (id, patch) => repos().memories.updateForCharacter(CHAT, id, patch as never),
    damaged: ['importance', 7],
    repair: { importance: 0.7 },
    other: { summary: 'Changed.' },
    refused: { importance: 7 },
  },
]

KINDS.push({
  what: 'an API key',
  table: 'api_keys',
  make: async () => (await repos().connections.createApiKey({ label: fresh('Key'), provider: 'OPENAI', key_value: 'not-a-key', isActive: true } as never)).id,
  update: (id, patch) => repos().connections.updateApiKey(id, patch as never),
  damaged: ['provider', ''],
  repair: { provider: 'OPENAI' },
  other: { label: 'Changed' },
  refused: { provider: '' },
})

describe.each(KINDS)('an update of $what', ({ table, make, update, damaged, repair, other, refused }) => {
  it('rejects when the row could not be read, and leaves it alone', async () => {
    const id = await make()
    const before = rowOf(table, id)
    const mend = instance.breakTable(table)
    try {
      await expect(update(id, other)).rejects.toMatchObject({ code: 'READ_FAILED' })
    } finally {
      mend()
    }
    expect(rowOf(table, id)).toEqual(before)
  })

  it('lands when it repairs what the schema refuses in the stored row', async () => {
    const id = await make()
    damage(table, id, ...damaged)
    expect(await update(id, repair)).toMatchObject({ ...repair, id })
    expect(rowOf(table, id)[damaged[0]]).not.toEqual(damaged[1])
    // The row is whole again: the next edit goes through.
    expect(await update(id, other)).toMatchObject(other)
  })

  it('rejects when the damage is in a field it does not name, and leaves the bytes alone', async () => {
    const id = await make()
    damage(table, id, ...damaged)
    const before = rowOf(table, id)
    await expect(update(id, other)).rejects.toMatchObject({
      code: 'INVALID_ROW', collection: table, id, issues: [expect.stringContaining(damaged[0])],
    })
    expect(rowOf(table, id)).toEqual(before)
  })

  it('is refused as the caller\'s mistake when the patch is at fault, on a sound row and a damaged one', async () => {
    const id = await make()
    await expect(update(id, refused)).rejects.toMatchObject({ name: 'ZodError' })
    damage(table, id, ...damaged)
    const before = rowOf(table, id)
    await expect(update(id, refused)).rejects.toMatchObject({ name: 'ZodError' })
    expect(rowOf(table, id)).toEqual(before)
  })

  it('answers null for a row that is not there', async () => {
    expect(await update(NOWHERE, other)).toBeNull()
  })
})

describe('content that is kept in a store', () => {
  it.each(['groups', 'projects'] as const)('%s: nothing is written to the store of a damaged row, and a repair takes the content along', async (key) => {
    const repo = repos()[key]
    const { id, officialMountPointId } = await repo.create({ name: fresh('Troupe'), description: 'As it was.' } as never)
    const description = () => readDatabaseDocumentIfExists(officialMountPointId!, 'description.md')
    damage(key, id, 'name', '')
    await expect(repo.update(id, { description: 'Changed.' })).rejects.toMatchObject({ code: 'INVALID_ROW' })
    expect(await description()).toBe('As it was.')

    expect(await repo.update(id, { name: 'The Strolling Players', description: 'Changed.' })).toMatchObject({ description: 'Changed.' })
    expect(await description()).toBe('Changed.')
  })

  it('a refused change of a column writes nothing to the store either', async () => {
    const { id, officialMountPointId } = await repos().groups.create({ name: fresh('Troupe'), description: 'As it was.' } as never)
    await expect(repos().groups.update(id, { name: '', description: 'Changed.' })).rejects.toMatchObject({ name: 'ZodError' })
    expect(await readDatabaseDocumentIfExists(officialMountPointId!, 'description.md')).toBe('As it was.')
  })
})

describe('a roleplay template', () => {
  it.each([
    [['[', ']'], '["[","]"]'],
    [null, 'null'],
    ['+', '"+"'],
  ])('keeps the narration marks %j through an edit of another field', async (narrationDelimiters, stored) => {
    const { id } = await repos().roleplayTemplates.create({ name: fresh('Marks'), systemPrompt: 'Write.', isBuiltIn: false, narrationDelimiters } as never)
    expect(await repos().roleplayTemplates.update(id, { description: 'Changed.' })).toMatchObject({ narrationDelimiters })
    expect(rowOf('roleplay_templates', id).narrationDelimiters).toBe(stored)
    expect(await repos().roleplayTemplates.findById(id)).toMatchObject({ narrationDelimiters, description: 'Changed.' })
  })
})

describe('a document moved onto its own older row', () => {
  it('leaves the older row where it is when the move cannot be written', async () => {
    const at = `${fresh('Harbor')}.md`
    const older = await repos().chatDocuments.create({ chatId: CHAT, filePath: at, scope: 'project', isActive: false } as never)
    const moving = await repos().chatDocuments.create({ chatId: CHAT, filePath: `${fresh('Harbor')}.md`, scope: 'project' } as never)
    damage('chat_documents', moving.id, 'createdAt', 'yesterday')
    await expect(repos().chatDocuments.update(moving.id, { filePath: at })).rejects.toMatchObject({ code: 'INVALID_ROW' })
    expect(rowOf('chat_documents', older.id)).toBeDefined()
    expect(rowOf('chat_documents', moving.id).filePath).not.toBe(at)
  })
})

describe('writes that work their patch out from the row', () => {
  const seat = '77777777-7777-4777-8777-777777777777'
  const tag = '66666666-6666-4666-8666-666666666666'
  const chat = async () => (await repos().chats.create({
    title: fresh('Chat'), tags: [], participants: [{
      id: seat, type: 'CHARACTER', characterId: CHAT, controlledBy: 'llm', displayOrder: 0, isActive: true, status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }],
  } as never)).id
  const newSeat = { type: 'CHARACTER', characterId: CHAT, controlledBy: 'llm', displayOrder: 1 } as never

  const WRITES: Array<[string, (id: string) => Promise<unknown>]> = [
    ['addTag', (id) => repos().chats.addTag(id, tag)],
    ['removeTag', (id) => repos().chats.removeTag(id, tag)],
    ['addParticipant', (id) => repos().chats.addParticipant(id, newSeat)],
    ['updateParticipant', (id) => repos().chats.updateParticipant(id, seat, { displayOrder: 3 })],
    ['setParticipantStatus', (id) => repos().chats.setParticipantStatus(id, seat, 'silent')],
    ['removeParticipant', (id) => repos().chats.removeParticipant(id, seat)],
    ['addImpersonation', (id) => repos().chats.addImpersonation(id, seat)],
    ['removeImpersonation', (id) => repos().chats.removeImpersonation(id, seat)],
    ['setActiveTypingParticipant', (id) => repos().chats.setActiveTypingParticipant(id, null)],
    ['a seat saved with the conversion of its room', (id) => repos().chats.updateParticipant(id, seat, { displayOrder: 3 }, { convertRoom: { converted: false } })],
  ]
  it.each(WRITES)('chats.%s tells a chat it could not read, and a damaged one, from no chat', async (_name, write) => {
    const id = await chat()
    const mend = instance.breakTable('chats')
    try {
      await expect(write(id)).rejects.toMatchObject({ code: 'READ_FAILED' })
    } finally {
      mend()
    }
    damage('chats', id, 'messageCount', 'several')
    const before = rowOf('chats', id)
    await expect(write(id)).rejects.toMatchObject({ code: 'INVALID_ROW' })
    expect(rowOf('chats', id)).toEqual(before)
  })

  it('a chat keeps its date through an edit that does not name it, and takes the one an edit names', async () => {
    const id = await chat()
    damage('chats', id, 'updatedAt', '2026-01-02T03:04:05.000Z')
    expect(await repos().chats.update(id, { isPaused: true })).toMatchObject({ updatedAt: '2026-01-02T03:04:05.000Z', isPaused: true })
    expect(rowOf('chats', id).updatedAt).toBe('2026-01-02T03:04:05.000Z')
    await repos().chats.update(id, { title: 'The lock', updatedAt: '2026-02-02T03:04:05.000Z' })
    expect(rowOf('chats', id)).toMatchObject({ title: 'The lock', updatedAt: '2026-02-02T03:04:05.000Z' })
  })

  it.each([
    ['addTag', (id: string) => repos().characters.addTag(id, tag)],
    ['removeTag', (id: string) => repos().characters.removeTag(id, tag)],
    ['patchMetadata', (id: string) => repos().characters.patchMetadata(id, { set: { mood: 'calm' }, unset: [] })],
    ['setDefaultSystemPrompt', (id: string) => repos().characters.setDefaultSystemPrompt(id, null)],
  ])('characters.%s does too', async (_name, write) => {
    const { id } = await repos().characters.create({ name: fresh('Barnaby') } as never)
    const mend = instance.breakTable('characters')
    try {
      await expect(write(id)).rejects.toMatchObject({ code: 'READ_FAILED' })
    } finally {
      mend()
    }
    damage('characters', id, 'controlledBy', 'nobody')
    await expect(write(id)).rejects.toMatchObject({ code: 'INVALID_ROW' })
  })

  it('a default prompt that was set, on a character that cannot be read back, is not a prompt that is gone', async () => {
    const characters = repos().characters
    const { id } = await characters.create({ name: fresh('Barnaby') } as never)
    await characters.addSystemPrompt(id, { name: 'Plain', content: 'Be plain.', isDefault: true })
    const formal = (await characters.addSystemPrompt(id, { name: 'Formal', content: 'Be formal.', isDefault: false }))!
    // The table goes as soon as the column has been written.
    let mend = () => {}
    const writes = characters as unknown as { syncDefaultPromptColumn: (...args: unknown[]) => Promise<void> }
    const write = writes.syncDefaultPromptColumn.bind(characters)
    const spy = jest.spyOn(writes, 'syncDefaultPromptColumn').mockImplementation(async (...args) => {
      await write(...args)
      mend = instance.breakTable('characters')
    })
    try {
      await expect(characters.setDefaultSystemPrompt(id, formal.id)).rejects.toMatchObject({ code: 'READ_FAILED' })
    } finally {
      mend()
      spy.mockRestore()
    }
    expect(rowOf('characters', id).defaultSystemPromptId).toBe(formal.id)
    // Asked again, it answers the character with the prompt it chose.
    expect(await characters.setDefaultSystemPrompt(id, formal.id)).toMatchObject({ id, defaultSystemPromptId: formal.id })
  })
})

describe('a vector for a text that was embedded', () => {
  const hash = { expectedTextHash: 'not the text it has' }
  it.each([
    ['conversation_chunks', (id: string) => repos().conversationChunks.updateEmbedding(id, new Float32Array([1]), hash)],
    ['conversation_chunks', (id: string) => repos().conversationChunks.clearEmbedding(id, hash)],
    ['doc_mount_chunks', (id: string) => repos().docMountChunks.updateEmbedding(id, new Float32Array([1]), hash)],
  ])('%s: a chunk that could not be read is not a chunk that is gone', async (table, write) => {
    expect(await write(NOWHERE)).toBe(false)
    const mend = instance.breakTable(table)
    try {
      await expect(write(NOWHERE)).rejects.toMatchObject({ code: 'READ_FAILED' })
    } finally {
      mend()
    }
  })
})
