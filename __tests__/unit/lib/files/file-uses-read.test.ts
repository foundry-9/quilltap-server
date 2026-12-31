/**
 * Nothing on a path that deletes files, or previews such a delete, reads a
 * transcript to find them (refactor 5.1, S13.P4). What the messages of some
 * chats carry is `chats.findAttachmentIdsInChats`, tested here on a real
 * database; what uses a file is `chats.findAttachmentUses`
 * (file-uses-from-messages.test.ts).
 */

import { randomUUID } from 'crypto'
import { rawQuery } from '@/lib/database/manager'
import { chatRows } from '../../../helpers/chat-rows'
import { defineFence } from '../../../helpers/fence'

describe('findAttachmentIdsInChats', () => {
  let chats: ReturnType<typeof chatRows>
  beforeEach(() => {
    chats = chatRows()
    jest.mocked(rawQuery).mockClear()
  })
  afterEach(() => chats.close())

  it('names each file once, in transcript order, in one query however many chats', async () => {
    const ids = Array.from({ length: 600 }, (_, n) => {
      const id = chats.addChat(`Evening ${n}`)
      if (n < 3) chats.addMessage(id, { attachments: [`map-${n}`, 'sketch'] })
      return id
    })
    chats.addMessage(chats.addChat('Not asked about'), { attachments: ['elsewhere'] })
    for (const attachments of [null, '', '[]', 'null']) chats.addMessage(ids[0], { attachments })
    expect(await chats.repository.findAttachmentIdsInChats(ids)).toEqual({ ids: ['map-0', 'sketch', 'map-1', 'map-2'], unreadable: [] })
    expect(rawQuery).toHaveBeenCalledTimes(1)
  })

  it('asks nothing for no chats, and answers none for a chat without lines', async () => {
    expect(await chats.repository.findAttachmentIdsInChats([])).toEqual({ ids: [], unreadable: [] })
    expect(rawQuery).not.toHaveBeenCalled()
    expect(await chats.repository.findAttachmentIdsInChats([chats.addChat('Empty')])).toEqual({ ids: [], unreadable: [] })
  })

  it('counts a message whose row does not validate', async () => {
    const chatId = chats.addChat('The Orangery')
    const messageId = chats.addMessage(chatId, { attachments: ['map'] })
    chats.db.prepare(`UPDATE chat_messages SET createdAt = 'yesterday' WHERE id = ?`).run(messageId)
    expect(await chats.repository.findAttachmentIdsInChats([chatId])).toEqual({ ids: ['map'], unreadable: [] })
  })

  it.each([
    ['cut short', '["map", "'],
    ['no list', '{"file":"map"}'],
    ['a list put in quotes', '"[\\"map\\"]"'],
    ['a list with an entry that is an object', '["map", {"id":"sketch"}]'],
    ['a list with an entry that is null', '[null]'],
  ])('names the message whose list is damaged beside the files of the others: %s', async (_what, attachments) => {
    const chatId = chats.addChat('The Orangery')
    chats.addMessage(chatId, { attachments: ['fern'] })
    const id = chats.addMessage(chatId, { attachments })
    chats.addMessage(chatId, { attachments: ['moss'] })
    expect(await chats.repository.findAttachmentIdsInChats([chatId])).toEqual({ ids: ['fern', 'moss'], unreadable: [id] })
  })

  it('throws when the messages cannot be read', async () => {
    chats.breakReads()
    await expect(chats.repository.findAttachmentIdsInChats([randomUUID()])).rejects.toMatchObject({ code: 'READ_FAILED' })
  })
})

defineFence({
  name: 'a transcript read to find files or what uses them',
  door: 'chats.findAttachmentIdsInChats(chatIds) for what the lines of some chats carry, chats.findAttachmentUses(ids) for which messages use a file (lib/database/repositories/chats-messages.ops.ts)',
  roots: ['lib/files', 'lib/cascade-delete.ts', 'lib/console-engine/attachments.ts'],
  sees: ['lib/files/files-of-deleted-chats.ts', 'lib/files/get-file-associations.ts', 'lib/files/dissociate-stored-file.ts', 'lib/cascade-delete.ts', 'lib/console-engine/attachments.ts'],
  find: /\b(?:getMessages|readEveryEvent)\s*\(/,
  catches: [
    'const ids = collectAttachmentIds(await repos.chats.getMessages(chatId))',
    'for (const chat of chats) read(await getRepositories().chats\n  .getMessages(chat.id))',
    'const { rows } = await repos.chats.readEveryEvent(chatId)',
  ],
  passes: [
    'const { ids } = await repos.chats.findAttachmentIdsInChats(chatIds)',
    '// getMessages(chatId) would read every line',
    'const count = await repos.chats.getMessageCount(chatId)',
  ],
})
