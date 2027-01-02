/**
 * Which messages use a file is read from the messages (refactor 5.1, S6.P3).
 *
 * `message.attachments` is the fact. What a stored file is filed for (its
 * link's subjects) names owners, and a writer that attached a file without
 * filing it left the delete believing that nothing used it (L110). The chats
 * and messages are the real repository over a real database, and no subject is
 * ever written.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

const mockDeleteFile = jest.fn()
jest.mock('@/lib/mount-index/file-ops', () => ({ deleteFile: (...args: unknown[]) => mockDeleteFile(...args) }))

import { randomUUID } from 'crypto'
import { rawQuery } from '@/lib/database/manager'
import { logger } from '@/lib/logger'
import { deleteStoredFile, deleteStoredFiles } from '@/lib/files/delete-stored-file'
import { getFileAssociations } from '@/lib/files/get-file-associations'
import { chatRows } from '../../../helpers/chat-rows'
import { defineFence } from '../../../helpers/fence'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const MAP = randomUUID()
const SKETCH = randomUUID()
const KEEP = randomUUID()

let chats: ReturnType<typeof chatRows>
let repos: FakeRepositories
let links: Map<string, { id: string; mountPointId: string; relativePath: string; fileName: string; originalMimeType: string; sha256: string }>

beforeEach(() => {
  chats = chatRows()
  links = new Map([MAP, SKETCH].map((id) => [id, {
    id, mountPointId: 'library', relativePath: `Maps/${id}.md`, fileName: id === MAP ? 'harbour.md' : 'sketch.md', originalMimeType: 'text/markdown', sha256: 'a'.repeat(64),
  }]))
  repos = useFakeRepositories({
    chats: chats.stubs,
    users: { findImages: async () => [] },
    characters: { findPictureUsers: async () => [] },
    docMountLinkMeta: { findSubjectsByLinkIds: async () => new Map(), findSubjectsByLinkIdsOrThrow: async () => new Map() },
    docMountFileLinks: {
      findByIdWithContent: async (id) => (links.get(id) ?? null) as never,
      findByIdsWithContentOrThrow: async (ids) => ids.flatMap((id) => links.get(id) ?? []) as never,
      removeSubjects: async () => 0,
    },
  })
  mockDeleteFile.mockReset().mockImplementation(async ({ mountPointId, relativePath }) => {
    for (const link of links.values()) if (link.relativePath === relativePath) links.delete(link.id)
    return { deleted: true, mountPointId, path: relativePath }
  })
  jest.mocked(rawQuery).mockClear()
  jest.mocked(logger.warn).mockClear()
})

afterEach(() => chats.close())

/** The Librarian attaches a file of the Library to a chat: a line that names it, and nothing filed. */
function attachedFromTheLibrary(attachments: string[] = [MAP]) {
  const chatId = chats.addChat('Tea at the Orangery')
  chats.addMessage(chatId, { content: 'Who has the map?' })
  const messageId = chats.addMessage(chatId, { content: 'I have laid the map on the table.', attachments, systemSender: 'librarian' })
  return { chatId, messageId, use: { chatId, chatName: 'Tea at the Orangery', messageId } }
}

describe('L110: a file attached to a chat and filed for nothing', () => {
  it('is used by the message that carries it', async () => {
    const { use } = attachedFromTheLibrary()
    expect((await getFileAssociations(MAP, repos.container)).messages).toEqual([use])
  })

  it('is in use when it is deleted, and stays', async () => {
    const { use } = attachedFromTheLibrary()
    expect(await deleteStoredFile(MAP, {}, repos.container))
      .toEqual({ status: 'in-use', linkId: MAP, associations: { characters: [], messages: [use] } })
    expect(await deleteStoredFiles([MAP, SKETCH], {}, repos.container))
      .toEqual({ status: 'in-use', associations: { characters: [], messages: [use] } })
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it.each([
    ['one', () => deleteStoredFile(MAP, { dissociate: true }, repos.container)],
    ['several', () => deleteStoredFiles([MAP], { dissociate: true }, repos.container)],
  ])('is taken off the message when it is deleted all the same (%s)', async (_door, remove) => {
    const { chatId, messageId } = attachedFromTheLibrary([MAP, KEEP])
    const other = chats.addMessage(chatId, { content: 'Another picture.', attachments: [KEEP] })

    expect(await remove()).toMatchObject({ status: 'deleted', dissociated: true })

    const row = chats.message(messageId)
    expect(JSON.parse(row.attachments)).toEqual([KEEP])
    expect(row.content).toMatch(/^I have laid the map on the table\.\n\n\[Attachment "harbour\.md" deleted .+\]$/)
    expect(chats.message(other)).toEqual({ content: 'Another picture.', attachments: JSON.stringify([KEEP]) })
  })
})

it('changes only the messages it was told of, as they are after the delete', async () => {
  const { messageId } = attachedFromTheLibrary()
  mockDeleteFile.mockImplementationOnce(async (file) => {
    chats.db.prepare('UPDATE chat_messages SET content = ? WHERE id = ?').run('Edited meanwhile.', messageId)
    return { deleted: true, mountPointId: file.mountPointId, path: file.relativePath }
  })
  await deleteStoredFile(MAP, { dissociate: true }, repos.container)
  expect(chats.message(messageId).content).toMatch(/^Edited meanwhile\.\n\n\[Attachment /)
})

describe('what counts as a use', () => {
  it('names each message once, in every chat, oldest first, and nothing that only mentions the file', async () => {
    const first = chats.addChat('The Orangery')
    const second = chats.addChat('The Boathouse')
    const both = chats.addMessage(second, { attachments: [MAP, SKETCH, MAP] })
    const one = chats.addMessage(first, { attachments: [KEEP, MAP] })
    for (const attachments of [null, '', '[]', 'null', [KEEP], [`${MAP}-copy`]]) chats.addMessage(first, { content: MAP, attachments })

    expect(await chats.repository.findAttachmentUses([MAP, SKETCH, MAP])).toEqual([
      { fileId: MAP, chatId: second, messageId: both },
      { fileId: SKETCH, chatId: second, messageId: both },
      { fileId: MAP, chatId: first, messageId: one },
    ])
    expect((await getFileAssociations([MAP, SKETCH], repos.container)).messages).toEqual([
      { chatId: second, chatName: 'The Boathouse', messageId: both },
      { chatId: first, chatName: 'The Orangery', messageId: one },
    ])
  })

  it('asks once for a folder of files, and not at all for none', async () => {
    const { use } = attachedFromTheLibrary()
    const many = Array.from({ length: 5000 }, () => randomUUID())
    expect(await chats.repository.findAttachmentUses([...many, MAP]))
      .toEqual([{ fileId: MAP, chatId: use.chatId, messageId: use.messageId }])
    expect(rawQuery).toHaveBeenCalledTimes(1)
    expect(await chats.repository.findAttachmentUses([])).toEqual([])
    expect(await chats.repository.findAttachmentUses([''])).toEqual([])
    expect(rawQuery).toHaveBeenCalledTimes(1)
  })

  it('finds the same in slices, and afterwards only what was stored since', async () => {
    const chatId = chats.addChat('The Orangery')
    const first = chats.addMessage(chatId, { attachments: [MAP] })
    for (let n = 0; n < 4_000; n++) chats.addMessage(chatId, { attachments: n % 2 ? [KEEP] : null })
    const last = chats.addMessage(chatId, { attachments: [SKETCH, MAP] })
    const wanted = [MAP, SKETCH]

    const pass = await chats.repository.findAttachmentUsesInSlices(wanted)
    expect(pass.uses).toEqual(await chats.repository.findAttachmentUses(wanted))
    expect(pass.uses.map((use) => use.messageId)).toEqual([first, last, last])

    expect(await chats.repository.findAttachmentUsesInSlices(wanted, pass.readTo)).toEqual({ uses: [], readTo: pass.readTo })
    const since = chats.addMessage(chatId, { attachments: [MAP] })
    expect((await chats.repository.findAttachmentUsesInSlices(wanted, pass.readTo)).uses).toEqual([{ fileId: MAP, chatId, messageId: since }])
  })

  it('begins again when the last message it read is gone, between two calls and between two slices', async () => {
    const chatId = chats.addChat('The Orangery')
    const first = chats.addMessage(chatId, { attachments: [MAP] })
    const rowOf = (id: string) => (chats.db.prepare('SELECT rowid AS at FROM chat_messages WHERE id = ?').get(id) as { at: number }).at
    const drop = (from: number) => chats.db.prepare('DELETE FROM chat_messages WHERE rowid >= ?').run(from)
    const last = chats.addMessage(chatId, { attachments: [KEEP] })
    const { readTo } = await chats.repository.findAttachmentUsesInSlices([MAP])
    expect(readTo).toEqual({ rowid: rowOf(last), id: last })

    drop(rowOf(last))
    const second = chats.addMessage(chatId, { attachments: [MAP] })
    expect(rowOf(second)).toBe(readTo!.rowid)
    const again = await chats.repository.findAttachmentUsesInSlices([MAP], readTo)
    expect(again).toEqual({ uses: [first, second].map((messageId) => ({ fileId: MAP, chatId, messageId })), readTo: { rowid: rowOf(second), id: second } })

    // 2,000 rows are one slice: its last one and all after it go while the pass rests.
    for (let n = 0; n < 2_500; n++) chats.addMessage(chatId, { attachments: [KEEP] })
    jest.spyOn(performance, 'now').mockImplementation(((t) => () => (t += 20))(0))
    let third = ''
    setImmediate(() => { drop(2_000); third = chats.addMessage(chatId, { attachments: [MAP] }) })
    const { uses } = await chats.repository.findAttachmentUsesInSlices([MAP])
    jest.mocked(performance.now).mockRestore()
    expect(rowOf(third)).toBe(2_000)
    expect(uses.map((use) => use.messageId)).toEqual([first, second, third])
  })

  it('gives others a turn between slices, sees what they store meanwhile, and throws when the messages cannot be read', async () => {
    const chatId = chats.addChat('The Orangery')
    for (let n = 0; n < 4_000; n++) chats.addMessage(chatId, { attachments: [KEEP] })
    jest.spyOn(performance, 'now').mockImplementation(((t) => () => (t += 20))(0))
    let meanwhile = ''
    setImmediate(() => { meanwhile = chats.addMessage(chatId, { attachments: [MAP] }) })
    const { uses } = await chats.repository.findAttachmentUsesInSlices([MAP])
    jest.mocked(performance.now).mockRestore()
    expect(meanwhile).not.toBe('')
    expect(uses).toEqual([{ fileId: MAP, chatId, messageId: meanwhile }])

    chats.db.exec('DROP TABLE chat_messages')
    await expect(chats.repository.findAttachmentUsesInSlices([MAP])).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it.each([
    ['cut short', `["${MAP}", "`],
    ['no list', JSON.stringify({ file: { id: MAP } })],
    ['a list put in quotes', JSON.stringify(JSON.stringify([MAP]))],
    ['a list with an entry that is an object', JSON.stringify([KEEP, { id: MAP }])],
    ['a list with an entry that is a list', JSON.stringify([[MAP]])],
  ])('counts a message whose list is damaged when its text holds the id: %s', async (_what, attachments) => {
    const chatId = chats.addChat('The Orangery')
    const messageId = chats.addMessage(chatId, { attachments })
    expect(await chats.repository.findAttachmentUses([SKETCH, MAP])).toEqual([{ fileId: MAP, chatId, messageId }])
    expect(await deleteStoredFile(MAP, {}, repos.container)).toMatchObject({ status: 'in-use' })

    // A forced delete goes ahead. The message cannot be written, keeps its text, and the log says so.
    expect(await deleteStoredFile(MAP, { dissociate: true }, repos.container)).toMatchObject({ status: 'deleted' })
    expect(chats.message(messageId)).toEqual({ content: 'Here it is.', attachments })
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/still names a stored file|attachments is damaged/), expect.objectContaining({ messageId }))
  })

  it('counts a message that does not validate, or whose chat does not or is gone', async () => {
    const { chatId, messageId } = attachedFromTheLibrary()
    chats.db.prepare(`UPDATE chat_messages SET createdAt = 'yesterday' WHERE id = ?`).run(messageId)
    chats.db.prepare(`UPDATE chats SET createdAt = 'yesterday' WHERE id = ?`).run(chatId)
    const gone = randomUUID()
    const stray = chats.addMessage(gone, { attachments: [MAP] })

    expect((await getFileAssociations(MAP, repos.container)).messages).toEqual([
      { chatId: gone, chatName: 'a chat that cannot be opened', messageId: stray },
      { chatId, chatName: 'a chat that cannot be opened', messageId },
    ])
  })

  it('is not decided by what the file is filed for', async () => {
    const { messageId, chatId } = attachedFromTheLibrary([KEEP])
    repos.mocks.docMountLinkMeta.findSubjectsByLinkIds.mockResolvedValue(new Map([[MAP, [messageId, chatId]]]))
    expect((await getFileAssociations(MAP, repos.container)).messages).toEqual([])
  })
})

describe('one message (`findMessage`)', () => {
  it('is null only when it is not there', async () => {
    const { chatId, messageId } = attachedFromTheLibrary()
    expect(await chats.repository.findMessage(chatId, messageId)).toMatchObject({ id: messageId, attachments: [MAP] })
    expect(await chats.repository.findMessage(randomUUID(), messageId)).toBeNull()
    chats.db.prepare(`UPDATE chat_messages SET createdAt = 'yesterday' WHERE id = ?`).run(messageId)
    await expect(chats.repository.findMessage(chatId, messageId))
      .rejects.toMatchObject({ code: 'INVALID_ROW', collection: 'chat_messages', id: messageId })
    chats.breakReads()
    await expect(chats.repository.findMessage(chatId, messageId)).rejects.toMatchObject({ code: 'READ_FAILED' })
  })
})

describe('a read that fails', () => {
  it('is not "no message uses it": the file stays', async () => {
    attachedFromTheLibrary()
    chats.breakReads()
    await expect(getFileAssociations(MAP, repos.container)).rejects.toThrow('no such table')
    for (const dissociate of [false, true]) {
      await expect(deleteStoredFile(MAP, { dissociate }, repos.container)).rejects.toThrow('no such table')
      await expect(deleteStoredFiles([MAP], { dissociate }, repos.container)).rejects.toThrow('no such table')
    }
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })
})

it('reads no transcript, however many chats there are', async () => {
  const messageIds = Array.from({ length: 20 }, (_, i) => {
    const chatId = chats.addChat(`Evening ${i}`)
    chats.addMessage(chatId)
    return chats.addMessage(chatId, { attachments: [i % 2 ? MAP : SKETCH] })
  })

  expect((await getFileAssociations([MAP, SKETCH], repos.container)).messages).toHaveLength(20)
  expect(await deleteStoredFile(MAP, { dissociate: true }, repos.container)).toMatchObject({ status: 'deleted' })
  expect(await deleteStoredFiles([SKETCH], { dissociate: true }, repos.container)).toMatchObject({ status: 'deleted', deleted: 1 })

  for (const id of messageIds) expect(chats.message(id).attachments).toBe('[]')
  expect(repos.mocks.chats.getMessages).not.toHaveBeenCalled()
  expect(repos.mocks.chats.findAll).not.toHaveBeenCalled()
})

defineFence({
  name: 'which messages use a file, asked of its subjects',
  door: 'chats.findAttachmentUses(ids) (lib/database/repositories/chats-messages.ops.ts)',
  roots: ['lib/files'],
  sees: ['lib/files/get-file-associations.ts', 'lib/files/dissociate-stored-file.ts', 'lib/files/delete-stored-file.ts'],
  find: [
    /\bfindSubjectsByLinkIds(?:OrThrow)?\(/,
    /subject\w*\.(?:has|includes)\(\s*(?:message\w*|msg|line|event)\.?(?:id|Id)?\s*\)/i,
  ],
  allowed: {
    'lib/files/files-of-deleted-chats.ts': { matches: 2, reason: 'asks what a picture is filed for, which says where it was made and whose it is, and compares those subjects with the ids of the lines of the deleted chats, which older pictures are filed for; what uses it is asked of chats.findAttachmentUses beside it' },
  },
  catches: [
    'const subjects = await repos.docMountLinkMeta.findSubjectsByLinkIds(refIds)',
    'const subjects = await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow([linkId])',
    'if (chatIsSubject || subjects.has(message.id)) found.push(message)',
    'if (subjectSet.has(messageId)) continue',
    'const own = linkSubjects.includes(line.id)',
  ],
  passes: [
    'const uses = await repos.chats.findAttachmentUses(refIds)',
    'const filed = await repos.docMountLinkMeta.findLinksBySubjects(subjectIds)',
    'if (refIds.includes(id)) continue',
  ],
})
